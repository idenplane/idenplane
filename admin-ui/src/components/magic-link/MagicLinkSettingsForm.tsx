import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import type { MagicLinkSettings } from '../../types';
import { updateRealm } from '../../api/realms';
import { formatDuration } from '../../utils/formatDuration';
import { usePermissions } from '../../hooks/usePermissions';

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

export default function MagicLinkSettingsForm({ realm }: MagicLinkSettingsFormProps) {
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const [form, setForm] = useState<MagicLinkSettings>(() => seedFromRealm(realm));

  // Reseed the editable form when the realm prop changes (e.g. after a refetch).
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const updateMutation = useMutation({
    mutationFn: () => updateRealm(realm.name, {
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

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div>
        <h2 className="text-lg font-semibold text-fg">Magic Link Settings</h2>
        <p className="mt-1 text-sm text-subtle">
          Passwordless sign-in by email: a sign-in link or a one-time code. Both need email delivery set up for the realm,
          go only to accounts with a verified address, and still apply MFA, lockouts, CAPTCHA and the other sign-in rules.
        </p>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="magicLinkEnabled"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <label htmlFor="magicLinkEnabled" className="text-sm font-medium text-muted">
          Enable Magic Link Authentication
        </label>
      </div>
      <p className="ms-6 -mt-4 text-xs text-subtle">
        Shows <strong>Email me a sign-in link</strong> on the hosted login page, and enables the magic-link API for
        custom login pages.
      </p>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="emailOtpLoginEnabled"
          checked={form.emailOtpLoginEnabled}
          onChange={(e) => setForm({ ...form, emailOtpLoginEnabled: e.target.checked })}
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <label htmlFor="emailOtpLoginEnabled" className="text-sm font-medium text-muted">
          Enable Sign-in with an Emailed Code
        </label>
      </div>
      <p className="ms-6 -mt-4 text-xs text-subtle">
        Shows <strong>Email me a code</strong> on the hosted login page: a six-digit code, valid for the link expiry
        below, entered in the same browser.
      </p>

      <div className="space-y-6">
        <div>
          <label htmlFor="expirySeconds" className="mb-1.5 block text-sm font-medium text-muted">
            Link Expiry Duration
          </label>
          <div className="flex items-center gap-3">
            <input
              id="expirySeconds"
              type="number"
              min={60}
              value={form.expirySeconds}
              onChange={(e) => setForm({ ...form, expirySeconds: Number(e.target.value) })}
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {formatDuration(form.expirySeconds)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            How long a sign-in link or code remains valid. Default: 5 minutes (300s). Minimum: 60 seconds; the login page
            uses at most one hour.
          </p>
        </div>

        <div>
          <label htmlFor="rateLimitPerEmail" className="mb-1.5 block text-sm font-medium text-muted">
            Rate Limit - Max Requests Per Email
          </label>
          <input
            id="rateLimitPerEmail"
            type="number"
            min={1}
            max={20}
            value={form.rateLimitPerEmail}
            onChange={(e) => setForm({ ...form, rateLimitPerEmail: Number(e.target.value) })}
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            Maximum number of sign-in links and codes sent to one email address within the rate limit window.
          </p>
        </div>

        <div>
          <label htmlFor="rateLimitWindowSeconds" className="mb-1.5 block text-sm font-medium text-muted">
            Rate Limit Window
          </label>
          <div className="flex items-center gap-3">
            <input
              id="rateLimitWindowSeconds"
              type="number"
              min={60}
              value={form.rateLimitWindowSeconds}
              onChange={(e) => setForm({ ...form, rateLimitWindowSeconds: Number(e.target.value) })}
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">seconds</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {formatDuration(form.rateLimitWindowSeconds)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            Time window for rate limiting. Default: 15 minutes (900s).
          </p>
        </div>
      </div>

      <div className="space-y-4 border-t border-line pt-6">
        <div>
          <h3 className="text-sm font-semibold text-muted">Email Customization</h3>
          <p className="mt-1 text-xs text-subtle">
            Overrides for the sign-in link email. Leave both blank to use the email theme, which is translated into the
            user's language; a value here is used for every language.
          </p>
        </div>

        <div>
          <label htmlFor="emailSubject" className="mb-1.5 block text-sm font-medium text-muted">
            Email Subject Line
          </label>
          <input
            id="emailSubject"
            type="text"
            value={form.emailSubject ?? ''}
            onChange={(e) => setForm({ ...form, emailSubject: e.target.value || null })}
            placeholder="Your sign-in link"
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            Subject line for the sign-in link email, in every language. Leave blank to use the theme's translated subject.
          </p>
        </div>

        <div>
          <label htmlFor="emailTemplate" className="mb-1.5 block text-sm font-medium text-muted">
            Custom Email Template
          </label>
          <textarea
            id="emailTemplate"
            value={form.emailTemplate ?? ''}
            onChange={(e) => setForm({ ...form, emailTemplate: e.target.value || null })}
            placeholder="Use {{magicLinkUrl}} to insert the magic link..."
            rows={6}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            Handlebars body replacing the theme's <code>magic-link</code> email template. Use {'{{magicLinkUrl}}'} for the
            link and {'{{email}}'} for the address. Leave blank to use the theme template (translated).
          </p>
        </div>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          Magic link settings updated successfully.
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          Failed to update magic link settings.
        </div>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">Read-only: only a super-admin can change realm settings.</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canManageServer || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}
