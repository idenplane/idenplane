import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Realm, EmailProviderType, EmailProviderConfig } from '../../types';
import { updateRealm, sendTestEmail, testRealmSmtp } from '../../api/realms';
import PasswordInput from '../PasswordInput';
import { getErrorMessage } from '../../utils/getErrorMessage';
import {
  Icons,
  ProviderSelectorGrid,
  MutationStatusBanner,
  type ProviderOption,
} from '../ui';
import { usePermissions } from '../../hooks/usePermissions';
import { useT, type Translator } from '../../i18n';

type EmailProviderFormProps = {
  realm: Realm;
};

type EmailFormState = {
  emailProvider: EmailProviderType;
  // SMTP
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPassword: string;
  smtpFrom: string;
  smtpSecure: boolean;
  // Resend
  resendApiKey: string;
  resendFrom: string;
  // SendGrid
  sendgridApiKey: string;
  sendgridFrom: string;
  // Mailgun
  mailgunApiKey: string;
  mailgunDomain: string;
  mailgunFrom: string;
  mailgunRegion: 'us' | 'eu';
  // Postmark
  postmarkServerToken: string;
  postmarkFrom: string;
};

function seedFromRealm(realm: Realm): EmailFormState {
  const cfg = (realm.emailProviderConfig ?? {}) as EmailProviderConfig;
  return {
    emailProvider: realm.emailProvider ?? 'smtp',
    smtpHost: realm.smtpHost ?? '',
    smtpPort: realm.smtpPort ?? 587,
    smtpUser: realm.smtpUser ?? '',
    smtpPassword: realm.smtpPassword ?? '',
    smtpFrom: realm.smtpFrom ?? '',
    smtpSecure: realm.smtpSecure ?? false,
    resendApiKey: cfg.resend?.apiKey ?? '',
    resendFrom: cfg.resend?.from ?? '',
    sendgridApiKey: cfg.sendgrid?.apiKey ?? '',
    sendgridFrom: cfg.sendgrid?.from ?? '',
    mailgunApiKey: cfg.mailgun?.apiKey ?? '',
    mailgunDomain: cfg.mailgun?.domain ?? '',
    mailgunFrom: cfg.mailgun?.from ?? '',
    mailgunRegion: cfg.mailgun?.region ?? 'us',
    postmarkServerToken: cfg.postmark?.serverToken ?? '',
    postmarkFrom: cfg.postmark?.from ?? '',
  };
}

function buildProviderConfig(form: EmailFormState): EmailProviderConfig {
  return {
    resend: { apiKey: form.resendApiKey, from: form.resendFrom },
    sendgrid: { apiKey: form.sendgridApiKey, from: form.sendgridFrom },
    mailgun: {
      apiKey: form.mailgunApiKey,
      domain: form.mailgunDomain,
      from: form.mailgunFrom,
      region: form.mailgunRegion,
    },
    postmark: { serverToken: form.postmarkServerToken, from: form.postmarkFrom },
  };
}

// ── Provider option cards ──────────────────────────────────────────────────

function ServerIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="8" rx="2" />
      <rect x="2" y="14" width="20" height="8" rx="2" />
      <line x1="6" y1="6" x2="6.01" y2="6" />
      <line x1="6" y1="18" x2="6.01" y2="18" />
    </svg>
  );
}

function GridIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
    </svg>
  );
}

function SendIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function StampIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 22h14" />
      <path d="M19.27 13.73A2.5 2.5 0 0 0 17 13h-1a2.5 2.5 0 0 0-2.5 2.5v.5H9v-.5A2.5 2.5 0 0 0 6.5 13h-1a2.5 2.5 0 0 0-2.23 1.37" />
      <path d="M12 13V7" />
      <circle cx="12" cy="4" r="3" />
    </svg>
  );
}

function providerOptions(t: Translator<'email'>['t']): ProviderOption<EmailProviderType>[] {
  return [
  {
    value: 'none',
    label: t('provider.none'),
    description: t('provider.noneDescription'),
    icon: <Icons.Ban className="h-5 w-5" />,
  },
  {
    value: 'smtp',
    label: 'SMTP',
    description: t('provider.smtpDescription'),
    icon: <ServerIcon className="h-5 w-5" />,
  },
  {
    value: 'resend',
    label: 'Resend',
    description: t('provider.resendDescription'),
    badge: t('provider.popular'),
    icon: <Icons.Zap className="h-5 w-5" />,
  },
  {
    value: 'sendgrid',
    label: 'SendGrid',
    description: t('provider.sendgridDescription'),
    icon: <GridIcon className="h-5 w-5" />,
  },
  {
    value: 'mailgun',
    label: 'Mailgun',
    description: t('provider.mailgunDescription'),
    icon: <SendIcon className="h-5 w-5" />,
  },
  {
    value: 'postmark',
    label: 'Postmark',
    description: t('provider.postmarkDescription'),
    icon: <StampIcon className="h-5 w-5" />,
  },
  ];
}

// ── Field helpers ──────────────────────────────────────────────────────────

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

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
      <label className="mb-1.5 block text-sm font-medium text-muted">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-subtle">{hint}</p>}
    </div>
  );
}

// ── Provider-specific field panels ────────────────────────────────────────

function SmtpFields({
  form,
  setForm,
}: {
  form: EmailFormState;
  setForm: React.Dispatch<React.SetStateAction<EmailFormState>>;
}) {
  const { t } = useT('email');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('smtp.host')} hint={t('smtp.hostHint')}>
          <input
            type="text"
            value={form.smtpHost}
            onChange={(e) => setForm((f) => ({ ...f, smtpHost: e.target.value }))}
            placeholder="smtp.example.com"
            dir="ltr"
            className={inputClass}
          />
        </Field>
        <Field label={t('smtp.port')} hint={t('smtp.portHint')}>
          <input
            type="number"
            min={1}
            max={65535}
            value={form.smtpPort}
            onChange={(e) => setForm((f) => ({ ...f, smtpPort: Number(e.target.value) }))}
            className={inputClass}
          />
        </Field>
      </div>

      <Field label={t('sender.address')} hint={t('sender.addressHint')}>
        <input
          type="email"
          value={form.smtpFrom}
          onChange={(e) => setForm((f) => ({ ...f, smtpFrom: e.target.value }))}
          placeholder="noreply@example.com"
          dir="ltr"
          className={inputClass}
        />
      </Field>

      <div className="grid grid-cols-2 gap-4">
        <Field label={t('smtp.username')}>
          <input
            type="text"
            value={form.smtpUser}
            onChange={(e) => setForm((f) => ({ ...f, smtpUser: e.target.value }))}
            placeholder={t('optional')}
            dir="ltr"
            className={inputClass}
          />
        </Field>
        <Field label={t('smtp.password')}>
          <PasswordInput
            value={form.smtpPassword}
            onChange={(e) => setForm((f) => ({ ...f, smtpPassword: e.target.value }))}
            placeholder={t('optional')}
            dir="ltr"
            className={inputClass}
          />
        </Field>
      </div>

      <label className="flex cursor-pointer items-center gap-2.5">
        <input
          type="checkbox"
          checked={form.smtpSecure}
          onChange={(e) => setForm((f) => ({ ...f, smtpSecure: e.target.checked }))}
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <span className="text-sm font-medium text-muted">{t('smtp.secure')}</span>
        <span className="text-xs text-subtle">{t('smtp.secureHint')}</span>
      </label>
    </div>
  );
}

function ApiKeyFromFields({
  apiKeyValue,
  fromValue,
  apiKeyLabel,
  apiKeyHint,
  onApiKeyChange,
  onFromChange,
}: {
  apiKeyValue: string;
  fromValue: string;
  apiKeyLabel: string;
  apiKeyHint?: string;
  onApiKeyChange: (v: string) => void;
  onFromChange: (v: string) => void;
}) {
  const { t } = useT('email');
  return (
    <div className="space-y-4">
      <Field label={apiKeyLabel} hint={apiKeyHint}>
        <PasswordInput
          value={apiKeyValue}
          onChange={(e) => onApiKeyChange(e.target.value)}
          placeholder="••••••••••••••••"
          dir="ltr"
          className={inputClass}
        />
      </Field>
      <Field label={t('sender.address')} hint={t('sender.verifiedHint')}>
        <input
          type="email"
          value={fromValue}
          onChange={(e) => onFromChange(e.target.value)}
          placeholder="noreply@example.com"
          dir="ltr"
          className={inputClass}
        />
      </Field>
    </div>
  );
}

function MailgunFields({
  form,
  setForm,
}: {
  form: EmailFormState;
  setForm: React.Dispatch<React.SetStateAction<EmailFormState>>;
}) {
  const { t } = useT('email');
  return (
    <div className="space-y-4">
      <Field label={t('apiKey')} hint={t('mailgun.apiKeyHint')}>
        <PasswordInput
          value={form.mailgunApiKey}
          onChange={(e) => setForm((f) => ({ ...f, mailgunApiKey: e.target.value }))}
          placeholder="••••••••••••••••"
          dir="ltr"
          className={inputClass}
        />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('mailgun.domain')} hint={t('mailgun.domainHint')}>
          <input
            type="text"
            value={form.mailgunDomain}
            onChange={(e) => setForm((f) => ({ ...f, mailgunDomain: e.target.value }))}
            placeholder="mg.example.com"
            dir="ltr"
            className={inputClass}
          />
        </Field>
        <Field label={t('mailgun.region')}>
          <select
            value={form.mailgunRegion}
            onChange={(e) =>
              setForm((f) => ({ ...f, mailgunRegion: e.target.value as 'us' | 'eu' }))
            }
            className={inputClass}
          >
            <option value="us">{t('mailgun.regionUs', { host: 'api.mailgun.net' })}</option>
            <option value="eu">{t('mailgun.regionEu', { host: 'api.eu.mailgun.net' })}</option>
          </select>
        </Field>
      </div>
      <Field label={t('sender.address')} hint={t('mailgun.senderHint')}>
        <input
          type="email"
          value={form.mailgunFrom}
          onChange={(e) => setForm((f) => ({ ...f, mailgunFrom: e.target.value }))}
          placeholder="noreply@mg.example.com"
          dir="ltr"
          className={inputClass}
        />
      </Field>
    </div>
  );
}

function ProviderFields({
  form,
  setForm,
}: {
  form: EmailFormState;
  setForm: React.Dispatch<React.SetStateAction<EmailFormState>>;
}) {
  const { t } = useT('email');
  switch (form.emailProvider) {
    case 'smtp':
      return <SmtpFields form={form} setForm={setForm} />;
    case 'resend':
      return (
        <ApiKeyFromFields
          apiKeyLabel={t('apiKey')}
          apiKeyHint={t('resend.apiKeyHint')}
          apiKeyValue={form.resendApiKey}
          fromValue={form.resendFrom}
          onApiKeyChange={(v) => setForm((f) => ({ ...f, resendApiKey: v }))}
          onFromChange={(v) => setForm((f) => ({ ...f, resendFrom: v }))}
        />
      );
    case 'sendgrid':
      return (
        <ApiKeyFromFields
          apiKeyLabel={t('apiKey')}
          apiKeyHint={t('sendgrid.apiKeyHint')}
          apiKeyValue={form.sendgridApiKey}
          fromValue={form.sendgridFrom}
          onApiKeyChange={(v) => setForm((f) => ({ ...f, sendgridApiKey: v }))}
          onFromChange={(v) => setForm((f) => ({ ...f, sendgridFrom: v }))}
        />
      );
    case 'mailgun':
      return <MailgunFields form={form} setForm={setForm} />;
    case 'postmark':
      return (
        <ApiKeyFromFields
          apiKeyLabel={t('postmark.serverToken')}
          apiKeyHint={t('postmark.serverTokenHint')}
          apiKeyValue={form.postmarkServerToken}
          fromValue={form.postmarkFrom}
          onApiKeyChange={(v) => setForm((f) => ({ ...f, postmarkServerToken: v }))}
          onFromChange={(v) => setForm((f) => ({ ...f, postmarkFrom: v }))}
        />
      );
    default:
      return null;
  }
}

// ── Main component ─────────────────────────────────────────────────────────

export default function EmailProviderForm({ realm }: EmailProviderFormProps) {
  const { t } = useT('email');
  const { canManageServer, canWriteRealm } = usePermissions();
  const canWrite = canWriteRealm(realm.name);
  const queryClient = useQueryClient();
  const [form, setForm] = useState<EmailFormState>(() => seedFromRealm(realm));
  const [testEmailTo, setTestEmailTo] = useState('');

  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateRealm(realm.name, {
        emailProvider: form.emailProvider,
        emailProviderConfig: buildProviderConfig(form),
        smtpHost: form.smtpHost || null,
        smtpPort: form.smtpPort,
        smtpUser: form.smtpUser || null,
        smtpPassword: form.smtpPassword || null,
        smtpFrom: form.smtpFrom || null,
        smtpSecure: form.smtpSecure,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realm.name] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    },
  });

  const testMutation = useMutation({
    mutationFn: () => sendTestEmail(realm.name, testEmailTo),
  });

  const smtpTestMutation = useMutation({
    mutationFn: () => testRealmSmtp(realm.name),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  const providers = providerOptions(t);
  const activeProvider = providers.find((p) => p.value === form.emailProvider);
  const hasConfig = form.emailProvider !== 'none';

  return (
    <div className="space-y-6">
      {/* Provider selector */}
      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div>
          <h2 className="text-lg font-semibold text-fg">{t('provider.title')}</h2>
          <p className="mt-1 text-sm text-subtle">{t('provider.subtitle')}</p>
        </div>

        {/* Provider grid */}
        <ProviderSelectorGrid
          options={providers}
          value={form.emailProvider}
          onChange={(v) => setForm((f) => ({ ...f, emailProvider: v }))}
        />

        {/* Provider-specific fields */}
        {hasConfig && (
          <div className="rounded-lg border border-line bg-sunken p-5">
            <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-subtle">
              {t('provider.configuration', { provider: activeProvider?.label ?? '' })}
            </p>
            <ProviderFields form={form} setForm={setForm} />
          </div>
        )}

        {/* Status banner */}
        <MutationStatusBanner
          mutation={updateMutation}
          successMessage={t('saved')}
          errorFallback={t('saveFailed')}
        />

        {!canManageServer && (
          <p className="text-xs text-subtle">{t('readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canManageServer || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? t('common:status.saving') : t('common:actions.saveChanges')}
          </button>
        </div>
      </form>

      {/* Test email */}
      {hasConfig && (
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-fg">{t('testEmail.title')}</h3>
          <p className="mt-1 text-xs text-subtle">{t('testEmail.subtitle')}</p>
          <div className="mt-4 flex items-end gap-3">
            <div className="flex-1">
              <label className="mb-1.5 block text-sm font-medium text-muted">{t('testEmail.recipient')}</label>
              <input
                type="email"
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
                placeholder="you@example.com"
                dir="ltr"
                className={inputClass}
              />
            </div>
            <button
              type="button"
              onClick={() => { testMutation.reset(); testMutation.mutate(); }}
              disabled={!canWrite || testMutation.isPending || !testEmailTo}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
            >
              {testMutation.isPending ? t('testEmail.sending') : t('testEmail.send')}
            </button>
          </div>
          {testMutation.isSuccess && (
            <p role="status" className="mt-3 text-sm text-success-fg">
              ✓ {t('testEmail.sent')}
            </p>
          )}
          {testMutation.isError && (
            <p role="alert" className="mt-3 text-sm text-danger-fg">
              {getErrorMessage(testMutation.error, t('testEmail.failed'))}
            </p>
          )}
        </div>
      )}

      {/* Test connection */}
      {hasConfig && (
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-fg">{t('testConnection.title')}</h3>
          <p className="mt-1 text-xs text-subtle">{t('testConnection.subtitle')}</p>
          <div className="mt-4">
            <button
              type="button"
              onClick={() => { smtpTestMutation.reset(); smtpTestMutation.mutate(); }}
              disabled={!canWrite || smtpTestMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {smtpTestMutation.isPending ? t('testConnection.testing') : t('testConnection.button')}
            </button>
          </div>
          {smtpTestMutation.isSuccess && (
            <p role="status" className="mt-3 text-sm text-success-fg">
              ✓ {t('testConnection.success')}
            </p>
          )}
          {smtpTestMutation.isError && (
            <p role="alert" className="mt-3 text-sm text-danger-fg">
              {getErrorMessage(smtpTestMutation.error, t('testConnection.failed'))}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
