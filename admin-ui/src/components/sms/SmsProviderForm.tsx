import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useRef, useEffect, useState, type FormEvent } from 'react';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQueryClient } from '@tanstack/react-query';
import type { Realm, SmsProviderType, SmsProviderConfig } from '../../types';
import { updateRealm } from '../../api/realms';
import PasswordInput from '../PasswordInput';
import { formatDuration } from '../../utils/formatDuration';
import {
  Icons,
  ProviderSelectorGrid,
  Alert,
  Button,
  type ProviderOption,
} from '../ui';
import { usePermissions } from '../../hooks/usePermissions';
import { useT, type Translator } from '../../i18n';

type SmsProviderFormProps = {
  realm: Realm;
};

type SmsFormState = {
  smsMfaEnabled: boolean;
  smsProvider: SmsProviderType;
  smsFrom: string;
  // Twilio
  twilioAccountSid: string;
  twilioAuthToken: string;
  // Vonage
  vonageApiKey: string;
  vonageApiSecret: string;
  // AWS SNS
  awsAccessKeyId: string;
  awsSecretAccessKey: string;
  awsRegion: string;
  // Webhook
  webhookUrl: string;
  webhookHeaders: string;
  webhookTimeout: number;
  // OTP
  otpLength: number;
  otpExpirySeconds: number;
  // Rate limiting
  smsMaxRequestsPerUser: number;
  smsRateLimitWindow: number;
};

function seedFromRealm(realm: Realm): SmsFormState {
  const cfg = (realm.smsProviderConfig ?? {}) as SmsProviderConfig;
  return {
    smsMfaEnabled: realm.smsMfaEnabled ?? false,
    smsProvider: realm.smsProvider ?? 'none',
    smsFrom: realm.smsFrom ?? '',
    twilioAccountSid: cfg.twilioAccountSid ?? '',
    twilioAuthToken: cfg.twilioAuthToken ?? '',
    vonageApiKey: cfg.vonageApiKey ?? '',
    vonageApiSecret: cfg.vonageApiSecret ?? '',
    awsAccessKeyId: cfg.awsAccessKeyId ?? '',
    awsSecretAccessKey: cfg.awsSecretAccessKey ?? '',
    awsRegion: cfg.awsRegion ?? '',
    webhookUrl: cfg.webhookUrl ?? '',
    webhookHeaders: cfg.webhookHeaders ?? '{}',
    webhookTimeout: cfg.webhookTimeout ?? 30000,
    otpLength: realm.otpLength ?? 6,
    otpExpirySeconds: realm.otpExpirySeconds ?? 300,
    smsMaxRequestsPerUser: realm.smsMaxRequestsPerUser ?? 3,
    smsRateLimitWindow: realm.smsRateLimitWindow ?? 900,
  };
}

function buildProviderConfig(form: SmsFormState): SmsProviderConfig {
  // The server replaces this object, so omitted credentials are cleared.
  // The masked placeholder is sent back when a credential should be kept.
  return {
    twilioAccountSid: form.twilioAccountSid || undefined,
    twilioAuthToken: form.twilioAuthToken || undefined,
    vonageApiKey: form.vonageApiKey || undefined,
    vonageApiSecret: form.vonageApiSecret || undefined,
    awsAccessKeyId: form.awsAccessKeyId || undefined,
    awsSecretAccessKey: form.awsSecretAccessKey || undefined,
    awsRegion: form.awsRegion || undefined,
    webhookUrl: form.webhookUrl || undefined,
    webhookHeaders: form.webhookHeaders || undefined,
    webhookTimeout: form.webhookTimeout,
  };
}

// ── Icons ──────────────────────────────────────────────────────────────────

function PhoneIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.18h3a2 2 0 0 1 2 1.72c.13 1 .37 1.98.72 2.93a2 2 0 0 1-.45 2.11L7.91 8.91a16 16 0 0 0 6.18 6.18l.96-.96a2 2 0 0 1 2.11-.45c.95.35 1.93.59 2.93.72a2 2 0 0 1 1.73 2.02z" />
    </svg>
  );
}

function CloudIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
    </svg>
  );
}

function GlobeIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

// ── Provider options ───────────────────────────────────────────────────────

// Sample values shown as placeholders; they are not translated.
const SAMPLE_TWILIO_SID = 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const SAMPLE_VONAGE_KEY = 'a1b2c3d4';
const SAMPLE_WEBHOOK_HEADERS = '{"Authorization": "Bearer your-token"}';

function providerOptions(
  t: Translator<'sms'>['t'],
): ProviderOption<SmsProviderType>[] {
  return [
    {
      value: 'none',
      label: t('provider.none'),
      description: t('provider.noneDescription'),
      icon: <Icons.Ban className="h-5 w-5" />,
    },
    {
      value: 'twilio',
      label: 'Twilio',
      description: t('provider.twilioDescription'),
      badge: t('provider.popular'),
      icon: <PhoneIcon className="h-5 w-5" />,
    },
    {
      value: 'vonage',
      label: 'Vonage',
      description: t('provider.vonageDescription'),
      icon: <Icons.Zap className="h-5 w-5" />,
    },
    {
      value: 'aws-sns',
      label: 'AWS SNS',
      description: t('provider.awsSnsDescription'),
      icon: <CloudIcon className="h-5 w-5" />,
    },
    {
      value: 'webhook',
      label: 'Webhook',
      description: t('provider.webhookDescription'),
      icon: <GlobeIcon className="h-5 w-5" />,
    },
  ];
}

// ── Field helpers ──────────────────────────────────────────────────────────

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

type FieldFeedback = (name: string) => React.AriaAttributes | undefined;

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-muted">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs text-subtle">{hint}</p>}
    </div>
  );
}

// ── Provider-specific field panels ────────────────────────────────────────

function TwilioFields({
  form,
  setForm,
  field,
}: {
  field: FieldFeedback;
  form: SmsFormState;
  setForm: React.Dispatch<React.SetStateAction<SmsFormState>>;
}) {
  const { t } = useT('sms');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('twilio.accountSid')} hint={t('twilio.accountSidHint')}>
          <input
            type="text"
            value={form.twilioAccountSid}
            {...field('smsProviderConfig.twilioAccountSid')}
            onChange={(e) =>
              setForm((f) => ({ ...f, twilioAccountSid: e.target.value }))
            }
            placeholder={SAMPLE_TWILIO_SID}
            dir="ltr"
            className={inputClass}
          />
        </Field>
        <Field label={t('twilio.authToken')} hint={t('twilio.authTokenHint')}>
          <PasswordInput
            value={form.twilioAuthToken}
            {...field('smsProviderConfig.twilioAuthToken')}
            onChange={(e) =>
              setForm((f) => ({ ...f, twilioAuthToken: e.target.value }))
            }
            placeholder="••••••••••••••••"
            dir="ltr"
            className={inputClass}
          />
        </Field>
      </div>
    </div>
  );
}

function VonageFields({
  form,
  setForm,
  field,
}: {
  field: FieldFeedback;
  form: SmsFormState;
  setForm: React.Dispatch<React.SetStateAction<SmsFormState>>;
}) {
  const { t } = useT('sms');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('vonage.apiKey')} hint={t('vonage.apiKeyHint')}>
          <input
            type="text"
            value={form.vonageApiKey}
            {...field('smsProviderConfig.vonageApiKey')}
            onChange={(e) =>
              setForm((f) => ({ ...f, vonageApiKey: e.target.value }))
            }
            placeholder={SAMPLE_VONAGE_KEY}
            dir="ltr"
            className={inputClass}
          />
        </Field>
        <Field label={t('vonage.apiSecret')} hint={t('vonage.apiSecretHint')}>
          <PasswordInput
            value={form.vonageApiSecret}
            {...field('smsProviderConfig.vonageApiSecret')}
            onChange={(e) =>
              setForm((f) => ({ ...f, vonageApiSecret: e.target.value }))
            }
            placeholder="••••••••••••••••"
            dir="ltr"
            className={inputClass}
          />
        </Field>
      </div>
    </div>
  );
}

function AwsSnsFields({
  form,
  setForm,
  field,
}: {
  field: FieldFeedback;
  form: SmsFormState;
  setForm: React.Dispatch<React.SetStateAction<SmsFormState>>;
}) {
  const { t } = useT('sms');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('aws.accessKeyId')} hint={t('aws.accessKeyIdHint')}>
          <input
            type="text"
            value={form.awsAccessKeyId}
            {...field('smsProviderConfig.awsAccessKeyId')}
            onChange={(e) =>
              setForm((f) => ({ ...f, awsAccessKeyId: e.target.value }))
            }
            placeholder="AKIAIOSFODNN7EXAMPLE"
            dir="ltr"
            className={inputClass}
          />
        </Field>
        <Field label={t('aws.secretAccessKey')}>
          <PasswordInput
            value={form.awsSecretAccessKey}
            {...field('smsProviderConfig.awsSecretAccessKey')}
            onChange={(e) =>
              setForm((f) => ({ ...f, awsSecretAccessKey: e.target.value }))
            }
            placeholder="••••••••••••••••"
            dir="ltr"
            className={inputClass}
          />
        </Field>
      </div>
      <Field label={t('aws.region')} hint={t('aws.regionHint')}>
        <input
          type="text"
          value={form.awsRegion}
          {...field('smsProviderConfig.awsRegion')}
          onChange={(e) =>
            setForm((f) => ({ ...f, awsRegion: e.target.value }))
          }
          placeholder="us-east-1"
          dir="ltr"
          className={inputClass}
        />
      </Field>
    </div>
  );
}

function WebhookFields({
  form,
  setForm,
  field,
}: {
  field: FieldFeedback;
  form: SmsFormState;
  setForm: React.Dispatch<React.SetStateAction<SmsFormState>>;
}) {
  const { t } = useT('sms');
  return (
    <div className="space-y-4">
      <Field label={t('webhook.url')} hint={t('webhook.urlHint')}>
        <input
          type="url"
          value={form.webhookUrl}
          {...field('smsProviderConfig.webhookUrl')}
          onChange={(e) =>
            setForm((f) => ({ ...f, webhookUrl: e.target.value }))
          }
          placeholder="https://api.example.com/sms/send"
          dir="ltr"
          className={inputClass}
        />
      </Field>
      <Field
        label={t('webhook.headers')}
        hint={t('webhook.headersHint', {
          example: '{"Authorization": "Bearer token"}',
        })}
      >
        <textarea
          value={form.webhookHeaders}
          {...field('smsProviderConfig.webhookHeaders')}
          onChange={(e) =>
            setForm((f) => ({ ...f, webhookHeaders: e.target.value }))
          }
          placeholder={SAMPLE_WEBHOOK_HEADERS}
          dir="ltr"
          rows={2}
          className={`${inputClass} font-mono`}
        />
      </Field>
      <Field label={t('webhook.timeout')} hint={t('webhook.timeoutHint')}>
        <input
          type="number"
          min={1000}
          max={60000}
          value={form.webhookTimeout}
          {...field('smsProviderConfig.webhookTimeout')}
          onChange={(e) =>
            setForm((f) => ({ ...f, webhookTimeout: Number(e.target.value) }))
          }
          className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
        />
      </Field>
    </div>
  );
}

function ProviderFields({
  form,
  setForm,
  field,
}: {
  field: FieldFeedback;
  form: SmsFormState;
  setForm: React.Dispatch<React.SetStateAction<SmsFormState>>;
}) {
  switch (form.smsProvider) {
    case 'twilio':
      return <TwilioFields form={form} setForm={setForm} field={field} />;
    case 'vonage':
      return <VonageFields form={form} setForm={setForm} field={field} />;
    case 'aws-sns':
      return <AwsSnsFields form={form} setForm={setForm} field={field} />;
    case 'webhook':
      return <WebhookFields form={form} setForm={setForm} field={field} />;
    default:
      return null;
  }
}

// ── Main component ─────────────────────────────────────────────────────────

export default function SmsProviderForm({ realm }: SmsProviderFormProps) {
  const { t } = useT('sms');
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<SmsFormState>(() => seedFromRealm(realm));

  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const formRef = useRef<HTMLFormElement>(null);
  const updateMutation = useActionMutation({
    success: ['sms', 'saved'],
    gcTime: 0,
    mutationFn: () =>
      updateRealm(realm.name, {
        smsMfaEnabled: form.smsMfaEnabled,
        smsProvider: form.smsProvider,
        smsFrom: form.smsFrom || null,
        smsProviderConfig: buildProviderConfig(form),
        otpLength: form.otpLength,
        otpExpirySeconds: form.otpExpirySeconds,
        smsMaxRequestsPerUser: form.smsMaxRequestsPerUser,
        smsRateLimitWindow: form.smsRateLimitWindow,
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

  const providers = providerOptions(t);
  const activeProvider = providers.find((p) => p.value === form.smsProvider);
  const hasProvider = form.smsProvider !== 'none';

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
      {/* Enable SMS MFA toggle */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold text-fg">{t('mfa.title')}</h2>
            <p className="mt-1 text-sm text-subtle">{t('mfa.description')}</p>
            {!hasProvider && (
              <p className="mt-2 text-sm text-warning-fg">
                {t('mfa.needsProvider')}
              </p>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={form.smsMfaEnabled}
            {...field('smsMfaEnabled')}
            aria-label={t('mfa.toggle')}
            // Codes need a provider to be delivered; it can always be turned off.
            disabled={!hasProvider && !form.smsMfaEnabled}
            onClick={() =>
              setForm((f) => ({ ...f, smsMfaEnabled: !f.smsMfaEnabled }))
            }
            className={[
              'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50',
              form.smsMfaEnabled ? 'bg-accent' : 'bg-active',
            ].join(' ')}
          >
            <span
              className={[
                'inline-block h-5 w-5 transform rounded-full bg-surface shadow ring-0 transition-transform',
                form.smsMfaEnabled
                  ? 'translate-x-5 rtl:-translate-x-5'
                  : 'translate-x-0',
              ].join(' ')}
            />
          </button>
        </div>
      </div>

      {/* Provider selector */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="mb-4">
          <h3 className="text-base font-semibold text-fg">
            {t('provider.title')}
          </h3>
          <p className="mt-1 text-sm text-subtle">{t('provider.subtitle')}</p>
        </div>

        <ProviderSelectorGrid
          options={providers}
          value={form.smsProvider}
          onChange={(v) =>
            setForm((f) => ({
              ...f,
              smsProvider: v,
              // Without a provider no code can be delivered.
              smsMfaEnabled: v === 'none' ? false : f.smsMfaEnabled,
            }))
          }
          columnsClassName="grid-cols-3 sm:grid-cols-5"
        />

        {/* Sender / provider fields */}
        {hasProvider && (
          <div className="mt-5 space-y-5">
            {/* Sender number (shared across all providers) */}
            <div className="rounded-lg border border-line bg-sunken p-5">
              <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-subtle">
                {t('sender.title')}
              </p>
              <Field label={t('sender.from')} hint={t('sender.fromHint')}>
                <input
                  type="text"
                  value={form.smsFrom}
                  {...field('smsFrom')}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, smsFrom: e.target.value }))
                  }
                  placeholder="+12345678900"
                  dir="ltr"
                  className={inputClass}
                />
              </Field>
            </div>

            {/* Provider credentials */}
            <div className="rounded-lg border border-line bg-sunken p-5">
              <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-subtle">
                {t('provider.configuration', {
                  provider: activeProvider?.label ?? '',
                })}
              </p>
              <ProviderFields form={form} setForm={setForm} field={field} />
            </div>
          </div>
        )}
      </div>

      {/* OTP Settings */}
      {hasProvider && (
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h3 className="text-base font-semibold text-fg">{t('otp.title')}</h3>
          <p className="mt-1 text-xs text-subtle">{t('otp.subtitle')}</p>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Field label={t('otp.length')} hint={t('otp.lengthHint')}>
              <select
                value={form.otpLength}
                {...field('otpLength')}
                onChange={(e) =>
                  setForm((f) => ({ ...f, otpLength: Number(e.target.value) }))
                }
                className={inputClass}
              >
                {[4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {t('otp.digits', { count: n })}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('otp.expiry')} hint={t('otp.expiryHint')}>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={30}
                  max={600}
                  value={form.otpExpirySeconds}
                  {...field('otpExpirySeconds')}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      otpExpirySeconds: Number(e.target.value),
                    }))
                  }
                  className={inputClass}
                />
                <span className="shrink-0 rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
                  {formatDuration(form.otpExpirySeconds)}
                </span>
              </div>
            </Field>
          </div>
        </div>
      )}

      {/* Rate Limiting */}
      {hasProvider && (
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h3 className="text-base font-semibold text-fg">
            {t('rateLimit.title')}
          </h3>
          <p className="mt-1 text-xs text-subtle">{t('rateLimit.subtitle')}</p>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Field
              label={t('rateLimit.maxRequests')}
              hint={t('rateLimit.maxRequestsHint')}
            >
              <input
                type="number"
                min={1}
                max={10}
                value={form.smsMaxRequestsPerUser}
                {...field('smsMaxRequestsPerUser')}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    smsMaxRequestsPerUser: Number(e.target.value),
                  }))
                }
                className={inputClass}
              />
            </Field>
            <Field
              label={t('rateLimit.window')}
              hint={t('rateLimit.windowHint')}
            >
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={60}
                  max={3600}
                  value={form.smsRateLimitWindow}
                  {...field('smsRateLimitWindow')}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      smsRateLimitWindow: Number(e.target.value),
                    }))
                  }
                  className={inputClass}
                />
                <span className="shrink-0 rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
                  {formatDuration(form.smsRateLimitWindow)}
                </span>
              </div>
            </Field>
          </div>
        </div>
      )}

      {updateMutation.isError && !isAuthInterruption(updateMutation.error) && (
        <Alert>{getErrorMessage(updateMutation.error, t('saveFailed'))}</Alert>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">{t('readOnly')}</p>
      )}
      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={!canManageServer}
          loading={updateMutation.isPending}
          loadingLabel={t('common:status.saving')}
        >
          {t('common:actions.saveChanges')}
        </Button>
      </div>
    </form>
  );
}
