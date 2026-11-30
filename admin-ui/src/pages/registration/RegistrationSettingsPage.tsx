import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getRealmByName, updateRealm } from '../../api/realms';
import type { Realm } from '../../types';
import { usePermissions } from '../../hooks/usePermissions';

export default function RegistrationSettingsPage() {
  const { canManageServer } = usePermissions();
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
      <h1 className="text-2xl font-bold text-fg mb-6">Registration Settings</h1>

      <div className="bg-surface shadow-sm rounded-lg border border-line p-6">
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Registration toggle */}
          <div className="border-b border-line pb-6">
            <h2 className="text-lg font-medium text-fg mb-4">Registration</h2>
            <div className="space-y-4">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.registrationAllowed}
                  onChange={(e) => setForm({ ...form, registrationAllowed: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ml-2 text-sm text-muted">Allow self-registration</span>
              </label>

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.registrationApprovalRequired}
                  onChange={(e) => setForm({ ...form, registrationApprovalRequired: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ml-2 text-sm text-muted">Require admin approval</span>
              </label>

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.requireEmailVerification}
                  onChange={(e) => setForm({ ...form, requireEmailVerification: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ml-2 text-sm text-muted">Require email verification</span>
              </label>

              {realm?.registrationAllowed && name && (
                <p className="text-sm text-subtle">
                  Sign-up page:{' '}
                  <a
                    href={`/console/register/${encodeURIComponent(name)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline"
                  >
                    {`/console/register/${name}`}
                  </a>{' '}
                  (opens the realm's hosted sign-up page, with CAPTCHA, terms and custom attributes).
                </p>
              )}
            </div>
          </div>

          {/* Email domain restrictions */}
          <div className="border-b border-line pb-6">
            <h2 className="text-lg font-medium text-fg mb-4">Email Domain Restrictions</h2>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">
                Allowed email domains (comma-separated, leave empty for all)
              </label>
              <input
                type="text"
                value={form.allowedEmailDomains}
                onChange={(e) => setForm({ ...form, allowedEmailDomains: e.target.value })}
                className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                placeholder="example.com, company.org"
              />
            </div>
          </div>

          {/* Legal links */}
          <div className="border-b border-line pb-6">
            <h2 className="text-lg font-medium text-fg mb-4">Legal</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-muted mb-1">Terms of Service URL</label>
                <input
                  type="url"
                  value={form.termsOfServiceUrl}
                  onChange={(e) => setForm({ ...form, termsOfServiceUrl: e.target.value })}
                  className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder="https://example.com/terms"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-muted mb-1">Privacy Policy URL</label>
                <input
                  type="url"
                  value={form.privacyPolicyUrl}
                  onChange={(e) => setForm({ ...form, privacyPolicyUrl: e.target.value })}
                  className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder="https://example.com/privacy"
                />
              </div>
            </div>
          </div>

          {/* CAPTCHA settings */}
          <div>
            <h2 className="text-lg font-medium text-fg mb-4">CAPTCHA Protection</h2>
            <div className="space-y-4">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.captchaEnabled}
                  onChange={(e) => setForm({ ...form, captchaEnabled: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ml-2 text-sm text-muted">Enable CAPTCHA on registration</span>
              </label>

              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.captchaOnLogin}
                  onChange={(e) => setForm({ ...form, captchaOnLogin: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ml-2 text-sm text-muted">Require CAPTCHA on sign-in after failed attempts</span>
              </label>

              {form.captchaOnLogin && (
                <div className="pl-6">
                  <label htmlFor="captchaLoginAfterFailures" className="block text-sm font-medium text-muted mb-1">
                    Failed sign-ins before CAPTCHA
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
                    Counted per client IP and per account, within the brute-force failure window. The hosted sign-in
                    page shows the CAPTCHA only from then on. The password grant (API) cannot show one and stays
                    protected by the lockouts.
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
                <span className="ml-2 text-sm text-muted">Require CAPTCHA on the forgot-password page</span>
              </label>

              {captchaUsed && (
                <div className="pl-6 space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">Provider</label>
                    <select
                      value={form.captchaProvider}
                      onChange={(e) => setForm({ ...form, captchaProvider: e.target.value })}
                      className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                    >
                      <option value="recaptcha">reCAPTCHA v3</option>
                      <option value="hcaptcha">hCaptcha</option>
                    </select>
                  </div>

                  {form.captchaProvider === 'recaptcha' ? (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">Site Key</label>
                        <input
                          type="text"
                          value={form.recaptchaSiteKey}
                          onChange={(e) => setForm({ ...form, recaptchaSiteKey: e.target.value })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">Secret Key</label>
                        <input
                          type="password"
                          value={form.recaptchaSecretKey}
                          onChange={(e) => setForm({ ...form, recaptchaSecretKey: e.target.value })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">Score Threshold (0-1)</label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          max="1"
                          value={form.captchaScoreThreshold}
                          onChange={(e) => setForm({ ...form, captchaScoreThreshold: parseFloat(e.target.value) })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                        <p className="mt-1 text-xs text-subtle">Lower values are more restrictive (default: 0.5)</p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">Site Key</label>
                        <input
                          type="text"
                          value={form.hcaptchaSiteKey}
                          onChange={(e) => setForm({ ...form, hcaptchaSiteKey: e.target.value })}
                          className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-muted mb-1">Secret Key</label>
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
            <p className="text-xs text-subtle">Read-only: only a super-admin can change realm settings.</p>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canManageServer || mutation.isPending}
              className="px-4 py-2 bg-accent text-white rounded-md hover:bg-accent-hover disabled:opacity-50"
            >
              {mutation.isPending ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}