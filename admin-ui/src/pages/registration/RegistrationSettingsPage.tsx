import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getRealmByName, updateRealm } from '../../api/realms';
import type { Realm } from '../../types';
import { usePermissions } from '../../hooks/usePermissions';
import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';

export default function RegistrationSettingsPage() {
  const { canManageServer } = usePermissions();
  const { t, rich } = useT('registration');
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();

  const { data: realm, isLoading } = useQuery({
    queryKey: ['realm', name],
    queryFn: () => getRealmByName(name!),
    enabled: !!name,
  });

  const [form, setForm] = useState({
    registrationAllowed: true,
    registrationApprovalRequired: false,
    requireEmailVerification: false,
    allowedEmailDomains: '',
    termsOfServiceUrl: '',
    privacyPolicyUrl: '',
    captchaEnabled: false,
    captchaProvider: 'recaptcha',
    recaptchaSiteKey: '',
    recaptchaSecretKey: '',
    hcaptchaSiteKey: '',
    hcaptchaSecretKey: '',
    captchaScoreThreshold: 0.5,
    captchaOnLogin: false,
    captchaLoginAfterFailures: 3,
    captchaOnResetPassword: false,
  });

  // Seed the editable form from fetched data when the loaded realm changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm && realm !== seededRealm) {
    setSeededRealm(realm);
    setForm({
      registrationAllowed: realm.registrationAllowed ?? true,
      registrationApprovalRequired: realm.registrationApprovalRequired ?? false,
      requireEmailVerification: realm.requireEmailVerification ?? false,
      allowedEmailDomains: (realm.allowedEmailDomains || []).join(', '),
      termsOfServiceUrl: realm.termsOfServiceUrl || '',
      privacyPolicyUrl: realm.privacyPolicyUrl || '',
      captchaEnabled: realm.captchaEnabled ?? false,
      captchaProvider: realm.captchaProvider || 'recaptcha',
      recaptchaSiteKey: realm.recaptchaSiteKey || '',
      recaptchaSecretKey: realm.recaptchaSecretKey || '',
      hcaptchaSiteKey: realm.hcaptchaSiteKey || '',
      hcaptchaSecretKey: realm.hcaptchaSecretKey || '',
      captchaScoreThreshold: realm.captchaScoreThreshold ?? 0.5,
      captchaOnLogin: realm.captchaOnLogin ?? false,
      captchaLoginAfterFailures: realm.captchaLoginAfterFailures ?? 3,
      captchaOnResetPassword: realm.captchaOnResetPassword ?? false,
    });
  }

  const mutation = useMutation({
    mutationFn: (data: typeof form) => {
      const updateData = {
        ...data,
        allowedEmailDomains: data.allowedEmailDomains
          ? data.allowedEmailDomains.split(',').map((s) => s.trim()).filter(Boolean)
          : [],
      };
      return updateRealm(name!, updateData as unknown as Partial<Realm>);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', name] });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    mutation.mutate(form);
  };

  // The provider and keys serve every page that asks for a CAPTCHA.
  const captchaUsed = form.captchaEnabled || form.captchaOnLogin || form.captchaOnResetPassword;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent"></div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-fg mb-6">{t('settings.title')}</h1>

      <div className="bg-surface shadow-sm rounded-lg border border-line p-6">
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Registration toggle */}
          <div className="border-b border-line pb-6">
            <h2 className="text-lg font-medium text-fg mb-4">{t('settings.registration')}</h2>
            <div className="space-y-4">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.registrationAllowed}
                  onChange={(e) => setForm({ ...form, registrationAllowed: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('settings.allowSelfRegistration')}</span>
              </label>

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.registrationApprovalRequired}
                  onChange={(e) => setForm({ ...form, registrationApprovalRequired: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('settings.requireApproval')}</span>
              </label>

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.requireEmailVerification}
                  onChange={(e) => setForm({ ...form, requireEmailVerification: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('settings.requireEmailVerification')}</span>
              </label>

              {realm?.registrationAllowed && name && (
                <p className="text-sm text-subtle">
                  {rich('settings.signUpPage', {
                    link: (
                      <a
                        href={`/console/register/${encodeURIComponent(name)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent underline"
                      >
                        <Ltr>{`/console/register/${name}`}</Ltr>
                      </a>
                    ),
                  })}
                </p>
              )}
            </div>
          </div>

          {/* Email domain restrictions */}
          <div className="border-b border-line pb-6">
            <h2 className="text-lg font-medium text-fg mb-4">{t('settings.emailDomains')}</h2>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">
                {t('settings.allowedDomains')}
              </label>
              <input
                type="text"
                value={form.allowedEmailDomains}
                onChange={(e) => setForm({ ...form, allowedEmailDomains: e.target.value })}
                dir="ltr"
                className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                translate="no"
                placeholder="example.com, company.org"
              />
            </div>
          </div>

          {/* Legal links */}
          <div className="border-b border-line pb-6">
            <h2 className="text-lg font-medium text-fg mb-4">{t('settings.legal')}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-muted mb-1">{t('settings.termsUrl')}</label>
                <input
                  type="url"
                  value={form.termsOfServiceUrl}
                  onChange={(e) => setForm({ ...form, termsOfServiceUrl: e.target.value })}
                  dir="ltr"
                  className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder="https://example.com/terms"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-muted mb-1">{t('settings.privacyUrl')}</label>
                <input
                  type="url"
                  value={form.privacyPolicyUrl}
                  onChange={(e) => setForm({ ...form, privacyPolicyUrl: e.target.value })}
                  dir="ltr"
                  className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder="https://example.com/privacy"
                />
              </div>
            </div>
          </div>

          {/* CAPTCHA settings */}
          <div>
            <h2 className="text-lg font-medium text-fg mb-4">{t('settings.captcha')}</h2>
            <div className="space-y-4">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.captchaEnabled}
                  onChange={(e) => setForm({ ...form, captchaEnabled: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('settings.captchaOnRegistration')}</span>
              </label>

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.captchaOnLogin}
                  onChange={(e) => setForm({ ...form, captchaOnLogin: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('settings.captchaOnLogin')}</span>
              </label>

              {form.captchaOnLogin && (
                <div className="ps-6">
                  <label htmlFor="captchaLoginAfterFailures" className="block text-sm font-medium text-muted mb-1">
                    {t('settings.failuresBeforeCaptcha')}
                  </label>
                  <input
                    id="captchaLoginAfterFailures"
                    type="number"
                    min="1"
                    max="100"
                    value={form.captchaLoginAfterFailures}
                    onChange={(e) => setForm({ ...form, captchaLoginAfterFailures: parseInt(e.target.value, 10) || 1 })}
                    className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  />
                  <p className="mt-1 text-xs text-subtle">
                    {t('settings.failuresBeforeCaptchaHint')}
                  </p>
                </div>
              )}

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.captchaOnResetPassword}
                  onChange={(e) => setForm({ ...form, captchaOnResetPassword: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('settings.captchaOnReset')}</span>
              </label>

              {captchaUsed && (
                <div className="ps-6 space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">{t('settings.provider')}</label>
                    <select
                      value={form.captchaProvider}
                      onChange={(e) => setForm({ ...form, captchaProvider: e.target.value })}
                      className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                    >
                      <option value="recaptcha" translate="no">
                        reCAPTCHA v3
                      </option>
                      <option value="hcaptcha" translate="no">
                        hCaptcha
                      </option>
                    </select>
                  </div>

                  {form.captchaProvider === 'recaptcha' ? (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">{t('settings.siteKey')}</label>
                        <input
                          type="text"
                          value={form.recaptchaSiteKey}
                          onChange={(e) => setForm({ ...form, recaptchaSiteKey: e.target.value })}
                          dir="ltr"
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">{t('settings.secretKey')}</label>
                        <input
                          type="password"
                          value={form.recaptchaSecretKey}
                          onChange={(e) => setForm({ ...form, recaptchaSecretKey: e.target.value })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">{t('settings.scoreThreshold')}</label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          max="1"
                          value={form.captchaScoreThreshold}
                          onChange={(e) => setForm({ ...form, captchaScoreThreshold: parseFloat(e.target.value) })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                        <p className="mt-1 text-xs text-subtle">{t('settings.scoreThresholdHint')}</p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">{t('settings.siteKey')}</label>
                        <input
                          type="text"
                          value={form.hcaptchaSiteKey}
                          onChange={(e) => setForm({ ...form, hcaptchaSiteKey: e.target.value })}
                          dir="ltr"
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">{t('settings.secretKey')}</label>
                        <input
                          type="password"
                          value={form.hcaptchaSecretKey}
                          onChange={(e) => setForm({ ...form, hcaptchaSecretKey: e.target.value })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {!canManageServer && (
            <p className="text-xs text-subtle">{t('settings.readOnly')}</p>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canManageServer || mutation.isPending}
              className="px-4 py-2 bg-accent text-white rounded-md hover:bg-accent-hover disabled:opacity-50"
            >
              {mutation.isPending ? t('common:status.saving') : t('common:actions.saveChanges')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}