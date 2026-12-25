import { useFormSeed } from '../../hooks/useFormSeed';
import { useRealmSettings } from './useRealmSettings';
import type { Realm } from '../../types';
import { useT, useFormat } from '../../i18n';

type SecuritySettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm) {
  return {
    // Password Policy
    passwordMinLength: realm.passwordMinLength ?? 8,
    passwordRequireUppercase: realm.passwordRequireUppercase ?? false,
    passwordRequireLowercase: realm.passwordRequireLowercase ?? false,
    passwordRequireDigits: realm.passwordRequireDigits ?? false,
    passwordRequireSpecialChars: realm.passwordRequireSpecialChars ?? false,
    passwordHistoryCount: realm.passwordHistoryCount ?? 0,
    passwordMaxAgeDays: realm.passwordMaxAgeDays ?? 0,
    passwordBreachCheck: realm.passwordBreachCheck ?? false,
    passwordBreachMinCount: realm.passwordBreachMinCount ?? 1,
    // Brute Force Protection
    // Fallbacks match the server's new-realm defaults
    // (src/realms/realm-security-defaults.ts).
    bruteForceEnabled: realm.bruteForceEnabled ?? true,
    maxLoginFailures: realm.maxLoginFailures ?? 10,
    lockoutDuration: realm.lockoutDuration ?? 300,
    failureResetTime: realm.failureResetTime ?? 900,
    permanentLockoutAfter: realm.permanentLockoutAfter ?? 0,
    ipLockoutEnabled: realm.ipLockoutEnabled ?? true,
    ipLockoutMaxFailures: realm.ipLockoutMaxFailures ?? 50,
    ipLockoutWindow: realm.ipLockoutWindow ?? 900,
    ipLockoutDuration: realm.ipLockoutDuration ?? 900,
    // MFA
    mfaRequired: realm.mfaRequired ?? false,
    emailMfaEnabled: realm.emailMfaEnabled ?? false,
    // WebAuthn
    webAuthnEnabled: realm.webAuthnEnabled ?? false,
    webAuthnRpName: realm.webAuthnRpName ?? '',
    webAuthnRpId: realm.webAuthnRpId ?? '',
    webAuthnUserVerificationRequired:
      realm.webAuthnUserVerificationRequired ?? false,
    webAuthnMfaEnabled: realm.webAuthnMfaEnabled ?? true,
    // Rate Limiting
    rateLimitEnabled: realm.rateLimitEnabled ?? false,
    clientRateLimitPerMinute: realm.clientRateLimitPerMinute ?? 100,
    clientRateLimitPerHour: realm.clientRateLimitPerHour ?? 1000,
    userRateLimitPerMinute: realm.userRateLimitPerMinute ?? 30,
    userRateLimitPerHour: realm.userRateLimitPerHour ?? 300,
    ipRateLimitPerMinute: realm.ipRateLimitPerMinute ?? 60,
    ipRateLimitPerHour: realm.ipRateLimitPerHour ?? 600,
    // Impersonation
    impersonationEnabled: realm.impersonationEnabled ?? false,
    impersonationMaxDuration: realm.impersonationMaxDuration ?? 1800,
    // Risk Thresholds
    riskThresholdStepUp: realm.riskThresholdStepUp ?? 50,
    riskThresholdBlock: realm.riskThresholdBlock ?? 80,
    // Session Limits
    maxSessionsPerUser: realm.maxSessionsPerUser ?? 0,
    // Adaptive Authentication
    adaptiveAuthEnabled: realm.adaptiveAuthEnabled ?? false,
  };
}

export default function SecuritySettingsForm({
  realm,
}: SecuritySettingsFormProps) {
  const { t } = useT('realms');
  const format = useFormat();

  const [form, setForm] = useFormSeed(realm, seedFromRealm);

  const { formProps, field, footer } = useRealmSettings(
    realm.name,
    'security',
    form,
  );

  return (
    <form
      {...formProps}
      className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      {/* Password Policy */}
      <div className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.password.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.password.description')}
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.password.minLength')}
          </label>
          <input
            type="number"
            min={1}
            {...field('passwordMinLength')}
            value={form.passwordMinLength}
            onChange={(e) =>
              setForm({ ...form, passwordMinLength: Number(e.target.value) })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="passwordRequireUppercase"
              {...field('passwordRequireUppercase')}
              checked={form.passwordRequireUppercase}
              onChange={(e) =>
                setForm({ ...form, passwordRequireUppercase: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="passwordRequireUppercase"
              className="text-sm font-medium text-muted"
            >
              {t('security.password.uppercase')}
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="passwordRequireLowercase"
              {...field('passwordRequireLowercase')}
              checked={form.passwordRequireLowercase}
              onChange={(e) =>
                setForm({ ...form, passwordRequireLowercase: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="passwordRequireLowercase"
              className="text-sm font-medium text-muted"
            >
              {t('security.password.lowercase')}
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="passwordRequireDigits"
              {...field('passwordRequireDigits')}
              checked={form.passwordRequireDigits}
              onChange={(e) =>
                setForm({ ...form, passwordRequireDigits: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="passwordRequireDigits"
              className="text-sm font-medium text-muted"
            >
              {t('security.password.digits')}
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="passwordRequireSpecialChars"
              {...field('passwordRequireSpecialChars')}
              checked={form.passwordRequireSpecialChars}
              onChange={(e) =>
                setForm({
                  ...form,
                  passwordRequireSpecialChars: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="passwordRequireSpecialChars"
              className="text-sm font-medium text-muted"
            >
              {t('security.password.specialChars')}
            </label>
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.password.history')}
          </label>
          <input
            type="number"
            min={0}
            {...field('passwordHistoryCount')}
            value={form.passwordHistoryCount}
            onChange={(e) =>
              setForm({ ...form, passwordHistoryCount: Number(e.target.value) })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('security.password.historyHint')}
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.password.maxAge')}
          </label>
          <input
            type="number"
            min={0}
            {...field('passwordMaxAgeDays')}
            value={form.passwordMaxAgeDays}
            onChange={(e) =>
              setForm({ ...form, passwordMaxAgeDays: Number(e.target.value) })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('security.password.maxAgeHint')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="passwordBreachCheck"
            {...field('passwordBreachCheck')}
            checked={form.passwordBreachCheck}
            onChange={(e) =>
              setForm({ ...form, passwordBreachCheck: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="passwordBreachCheck"
            className="text-sm font-medium text-muted"
          >
            {t('security.password.breachCheck')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {t('security.password.breachCheckHint')}
        </p>
        {form.passwordBreachCheck && (
          <div className="ps-6">
            <label
              htmlFor="passwordBreachMinCount"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('security.password.breachMinCount')}
            </label>
            <input
              id="passwordBreachMinCount"
              type="number"
              min={1}
              {...field('passwordBreachMinCount')}
              value={form.passwordBreachMinCount}
              onChange={(e) =>
                setForm({
                  ...form,
                  passwordBreachMinCount: Number(e.target.value),
                })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('security.password.breachMinCountHint')}
            </p>
          </div>
        )}
      </div>

      {/* Brute Force Protection */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.bruteForce.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.bruteForce.description')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="bruteForceEnabled"
            {...field('bruteForceEnabled')}
            checked={form.bruteForceEnabled}
            onChange={(e) =>
              setForm({ ...form, bruteForceEnabled: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="bruteForceEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('security.bruteForce.enable')}
          </label>
        </div>

        {!form.bruteForceEnabled && (
          <div
            role="alert"
            data-testid="brute-force-off-warning"
            className="rounded-md border border-warning-soft bg-warning-soft p-3 text-sm text-warning-fg"
          >
            <p className="font-medium">{t('security.bruteForce.offTitle')}</p>
            <p className="mt-1">{t('security.bruteForce.offDescription')}</p>
          </div>
        )}

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.bruteForce.maxFailures')}
          </label>
          <input
            type="number"
            min={1}
            {...field('maxLoginFailures')}
            value={form.maxLoginFailures}
            onChange={(e) =>
              setForm({ ...form, maxLoginFailures: Number(e.target.value) })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('security.bruteForce.maxFailuresHint')}
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.bruteForce.lockoutDuration')}
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={1}
              {...field('lockoutDuration')}
              value={form.lockoutDuration}
              onChange={(e) =>
                setForm({ ...form, lockoutDuration: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.lockoutDuration)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('security.bruteForce.lockoutDurationHint')}
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.bruteForce.failureReset')}
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={1}
              {...field('failureResetTime')}
              value={form.failureResetTime}
              onChange={(e) =>
                setForm({ ...form, failureResetTime: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.failureResetTime)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('security.bruteForce.failureResetHint')}
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.bruteForce.permanentLockout')}
          </label>
          <input
            type="number"
            min={0}
            {...field('permanentLockoutAfter')}
            value={form.permanentLockoutAfter}
            onChange={(e) =>
              setForm({
                ...form,
                permanentLockoutAfter: Number(e.target.value),
              })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('security.bruteForce.permanentLockoutHint')}
          </p>
          {form.bruteForceEnabled && form.permanentLockoutAfter > 0 && (
            <p
              role="alert"
              data-testid="permanent-lockout-warning"
              className="mt-2 text-xs text-warning-fg"
            >
              {t('security.bruteForce.permanentLockoutWarning')}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="ipLockoutEnabled"
            {...field('ipLockoutEnabled')}
            checked={form.ipLockoutEnabled}
            onChange={(e) =>
              setForm({ ...form, ipLockoutEnabled: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="ipLockoutEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('security.bruteForce.ipLockout')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {t('security.bruteForce.ipLockoutHint')}
        </p>
        {form.bruteForceEnabled && form.ipLockoutEnabled && (
          <div className="grid grid-cols-1 gap-4 ps-6 sm:grid-cols-3">
            <div>
              <label
                htmlFor="ipLockoutMaxFailures"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('security.bruteForce.ipMaxFailures')}
              </label>
              <input
                id="ipLockoutMaxFailures"
                type="number"
                min={1}
                {...field('ipLockoutMaxFailures')}
                value={form.ipLockoutMaxFailures}
                onChange={(e) =>
                  setForm({
                    ...form,
                    ipLockoutMaxFailures: Number(e.target.value),
                  })
                }
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="ipLockoutWindow"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('security.bruteForce.ipWindow')}
              </label>
              <input
                id="ipLockoutWindow"
                type="number"
                min={1}
                max={43200}
                {...field('ipLockoutWindow')}
                value={form.ipLockoutWindow}
                onChange={(e) =>
                  setForm({ ...form, ipLockoutWindow: Number(e.target.value) })
                }
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="ipLockoutDuration"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('security.bruteForce.ipDuration')}
              </label>
              <input
                id="ipLockoutDuration"
                type="number"
                min={1}
                max={43200}
                {...field('ipLockoutDuration')}
                value={form.ipLockoutDuration}
                onChange={(e) =>
                  setForm({
                    ...form,
                    ipLockoutDuration: Number(e.target.value),
                  })
                }
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {/* MFA */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.mfa.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.mfa.description')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="mfaRequired"
            {...field('mfaRequired')}
            checked={form.mfaRequired}
            onChange={(e) =>
              setForm({ ...form, mfaRequired: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="mfaRequired"
            className="text-sm font-medium text-muted"
          >
            {t('security.mfa.required')}
          </label>
        </div>

        <div>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="emailMfaEnabled"
              {...field('emailMfaEnabled')}
              checked={form.emailMfaEnabled}
              onChange={(e) =>
                setForm({ ...form, emailMfaEnabled: e.target.checked })
              }
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="emailMfaEnabled"
              className="text-sm font-medium text-muted"
            >
              {t('security.mfa.email')}
            </label>
          </div>
          <p className="mt-1 ps-6 text-xs text-subtle">
            {t('security.mfa.emailHint')}
          </p>
        </div>
      </div>

      {/* WebAuthn */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.webAuthn.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.webAuthn.description')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="webAuthnEnabled"
            {...field('webAuthnEnabled')}
            checked={form.webAuthnEnabled}
            onChange={(e) =>
              setForm({ ...form, webAuthnEnabled: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="webAuthnEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('security.webAuthn.enable')}
          </label>
        </div>
        {form.webAuthnEnabled && (
          <div className="space-y-4 ps-6">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('security.webAuthn.rpName')}
              </label>
              <input
                type="text"
                {...field('webAuthnRpName')}
                value={form.webAuthnRpName}
                onChange={(e) =>
                  setForm({ ...form, webAuthnRpName: e.target.value })
                }
                placeholder={t('security.webAuthn.rpNamePlaceholder')}
                className="w-full max-w-md rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              <p className="mt-1 text-xs text-subtle">
                {t('security.webAuthn.rpNameHint')}
              </p>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('security.webAuthn.rpId')}
              </label>
              <input
                type="text"
                {...field('webAuthnRpId')}
                value={form.webAuthnRpId}
                onChange={(e) =>
                  setForm({ ...form, webAuthnRpId: e.target.value })
                }
                placeholder="example.com"
                dir="ltr"
                className="w-full max-w-md rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              <p className="mt-1 text-xs text-subtle">
                {t('security.webAuthn.rpIdHint')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="webAuthnUserVerificationRequired"
                {...field('webAuthnUserVerificationRequired')}
                checked={form.webAuthnUserVerificationRequired}
                onChange={(e) =>
                  setForm({
                    ...form,
                    webAuthnUserVerificationRequired: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="webAuthnUserVerificationRequired"
                className="text-sm font-medium text-muted"
              >
                {t('security.webAuthn.userVerification')}
              </label>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="webAuthnMfaEnabled"
                  {...field('webAuthnMfaEnabled')}
                  checked={form.webAuthnMfaEnabled}
                  onChange={(e) =>
                    setForm({ ...form, webAuthnMfaEnabled: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                <label
                  htmlFor="webAuthnMfaEnabled"
                  className="text-sm font-medium text-muted"
                >
                  {t('security.webAuthn.mfa')}
                </label>
              </div>
              <p className="mt-1 ps-6 text-xs text-subtle">
                {t('security.webAuthn.mfaHint')}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Rate Limiting */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.rateLimit.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.rateLimit.description')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="rateLimitEnabled"
            {...field('rateLimitEnabled')}
            checked={form.rateLimitEnabled}
            onChange={(e) =>
              setForm({ ...form, rateLimitEnabled: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="rateLimitEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('security.rateLimit.enable')}
          </label>
        </div>
        {form.rateLimitEnabled && (
          <div className="space-y-4 ps-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('security.rateLimit.clientPerMinute')}
                </label>
                <input
                  type="number"
                  min={1}
                  {...field('clientRateLimitPerMinute')}
                  value={form.clientRateLimitPerMinute}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientRateLimitPerMinute: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('security.rateLimit.clientPerHour')}
                </label>
                <input
                  type="number"
                  min={1}
                  {...field('clientRateLimitPerHour')}
                  value={form.clientRateLimitPerHour}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientRateLimitPerHour: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('security.rateLimit.userPerMinute')}
                </label>
                <input
                  type="number"
                  min={1}
                  {...field('userRateLimitPerMinute')}
                  value={form.userRateLimitPerMinute}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      userRateLimitPerMinute: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('security.rateLimit.userPerHour')}
                </label>
                <input
                  type="number"
                  min={1}
                  {...field('userRateLimitPerHour')}
                  value={form.userRateLimitPerHour}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      userRateLimitPerHour: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('security.rateLimit.ipPerMinute')}
                </label>
                <input
                  type="number"
                  min={1}
                  {...field('ipRateLimitPerMinute')}
                  value={form.ipRateLimitPerMinute}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ipRateLimitPerMinute: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('security.rateLimit.ipPerHour')}
                </label>
                <input
                  type="number"
                  min={1}
                  {...field('ipRateLimitPerHour')}
                  value={form.ipRateLimitPerHour}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ipRateLimitPerHour: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Impersonation */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.impersonation.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.impersonation.description')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="impersonationEnabled"
            {...field('impersonationEnabled')}
            checked={form.impersonationEnabled}
            onChange={(e) =>
              setForm({ ...form, impersonationEnabled: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="impersonationEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('security.impersonation.enable')}
          </label>
        </div>
        {form.impersonationEnabled && (
          <div className="ps-6">
            <label className="mb-1.5 block text-sm font-medium text-muted">
              {t('security.impersonation.maxDuration')}
            </label>
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={60}
                {...field('impersonationMaxDuration')}
                value={form.impersonationMaxDuration}
                onChange={(e) =>
                  setForm({
                    ...form,
                    impersonationMaxDuration: Number(e.target.value),
                  })
                }
                className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
                {format.duration(form.impersonationMaxDuration)}
              </span>
            </div>
            <p className="mt-1 text-xs text-subtle">
              {t('security.impersonation.maxDurationHint')}
            </p>
          </div>
        )}
      </div>

      {/* Risk Thresholds */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.risk.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.risk.description')}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-muted">
              {t('security.risk.stepUp')}
            </label>
            <input
              type="number"
              min={0}
              max={100}
              {...field('riskThresholdStepUp')}
              value={form.riskThresholdStepUp}
              onChange={(e) =>
                setForm({
                  ...form,
                  riskThresholdStepUp: Number(e.target.value),
                })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('security.risk.stepUpHint')}
            </p>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-muted">
              {t('security.risk.block')}
            </label>
            <input
              type="number"
              min={0}
              max={100}
              {...field('riskThresholdBlock')}
              value={form.riskThresholdBlock}
              onChange={(e) =>
                setForm({ ...form, riskThresholdBlock: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('security.risk.blockHint')}
            </p>
          </div>
        </div>
      </div>

      {/* Session Limits */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.sessions.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.sessions.description')}
          </p>
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('security.sessions.max')}
          </label>
          <input
            type="number"
            min={0}
            {...field('maxSessionsPerUser')}
            value={form.maxSessionsPerUser}
            onChange={(e) =>
              setForm({ ...form, maxSessionsPerUser: Number(e.target.value) })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('security.sessions.maxHint')}
          </p>
        </div>
      </div>

      {/* Adaptive Authentication */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('security.adaptive.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {t('security.adaptive.description')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="adaptiveAuthEnabled"
            {...field('adaptiveAuthEnabled')}
            checked={form.adaptiveAuthEnabled}
            onChange={(e) =>
              setForm({ ...form, adaptiveAuthEnabled: e.target.checked })
            }
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="adaptiveAuthEnabled"
            className="text-sm font-medium text-muted"
          >
            {t('security.adaptive.enable')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {t('security.adaptive.enableHint')}
        </p>
      </div>

      {footer}
    </form>
  );
}
