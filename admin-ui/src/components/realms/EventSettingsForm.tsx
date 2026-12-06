import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';
import { useT, useFormat } from '../../i18n';

type EventSettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm) {
  return {
    eventsEnabled: realm.eventsEnabled ?? false,
    eventsExpiration: realm.eventsExpiration ?? 604800,
    adminEventsEnabled: realm.adminEventsEnabled ?? false,
    loginEventRetentionDays: realm.loginEventRetentionDays ?? 30,
    adminEventRetentionDays: realm.adminEventRetentionDays ?? 90,
    deletionGracePeriodDays: realm.deletionGracePeriodDays ?? 14,
  };
}

export default function EventSettingsForm({ realm }: EventSettingsFormProps) {
  const { t } = useT('realms');
  const format = useFormat();
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(() => seedFromRealm(realm));

  // Reseed the editable form when the realm prop changes (e.g. after a refetch).
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateRealm(realm.name, {
        eventsEnabled: form.eventsEnabled,
        eventsExpiration: form.eventsExpiration,
        adminEventsEnabled: form.adminEventsEnabled,
        loginEventRetentionDays: form.loginEventRetentionDays,
        adminEventRetentionDays: form.adminEventRetentionDays,
        deletionGracePeriodDays: form.deletionGracePeriodDays,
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
        <h2 className="text-lg font-semibold text-fg">{t('events.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('events.description')}</p>
      </div>

      <div className="space-y-6">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="eventsEnabled"
            checked={form.eventsEnabled}
            onChange={(e) => setForm({ ...form, eventsEnabled: e.target.checked })}
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label htmlFor="eventsEnabled" className="text-sm font-medium text-muted">
            {t('events.loginEvents')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {t('events.loginEventsHint')}
        </p>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="adminEventsEnabled"
            checked={form.adminEventsEnabled}
            onChange={(e) => setForm({ ...form, adminEventsEnabled: e.target.checked })}
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label htmlFor="adminEventsEnabled" className="text-sm font-medium text-muted">
            {t('events.adminEvents')}
          </label>
        </div>
        <p className="ms-6 -mt-4 text-xs text-subtle">
          {t('events.adminEventsHint')}
        </p>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">
            {t('events.expiration')}
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={60}
              value={form.eventsExpiration}
              onChange={(e) =>
                setForm({ ...form, eventsExpiration: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">{t('events.seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.eventsExpiration)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('events.expirationHint')}
          </p>
        </div>
      </div>

      {/* Event Retention */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">{t('events.retention.title')}</h2>
          <p className="mt-1 text-sm text-subtle">{t('events.retention.description')}</p>
        </div>
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-muted">{t('events.retention.login')}</label>
            <input type="number" min={1} value={form.loginEventRetentionDays}
              onChange={(e) => setForm({ ...form, loginEventRetentionDays: Number(e.target.value) })}
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none" />
            <p className="mt-1 text-xs text-subtle">{t('events.retention.loginHint')}</p>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-muted">{t('events.retention.admin')}</label>
            <input type="number" min={1} value={form.adminEventRetentionDays}
              onChange={(e) => setForm({ ...form, adminEventRetentionDays: Number(e.target.value) })}
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none" />
            <p className="mt-1 text-xs text-subtle">{t('events.retention.adminHint')}</p>
          </div>
        </div>
      </div>

      {/* User Lifecycle */}
      <div className="space-y-6 border-t border-line pt-6">
        <div>
          <h2 className="text-lg font-semibold text-fg">{t('events.lifecycle.title')}</h2>
          <p className="mt-1 text-sm text-subtle">{t('events.lifecycle.description')}</p>
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted">{t('events.lifecycle.gracePeriod')}</label>
          <input type="number" min={0} value={form.deletionGracePeriodDays}
            onChange={(e) => setForm({ ...form, deletionGracePeriodDays: Number(e.target.value) })}
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none" />
          <p className="mt-1 text-xs text-subtle">
            {t('events.lifecycle.gracePeriodHint')}
          </p>
        </div>
      </div>

      {updateMutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('events.saved')}
        </div>
      )}
      {updateMutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('events.saveFailed')}
        </div>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">{t('readOnly')}</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canManageServer || updateMutation.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {updateMutation.isPending ? t('saving') : t('common:actions.saveChanges')}
        </button>
      </div>
    </form>
  );
}
