import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { getSigningKeyRotation, updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';
import { MutationStatusBanner } from '../ui/MutationStatusBanner';

type Props = { realm: Realm };

function seedFromRealm(realm: Realm) {
  return {
    signingKeyRotationDays: realm.signingKeyRotationDays ?? 0,
    signingKeyPrePublishHours: realm.signingKeyPrePublishHours ?? 24,
    signingKeyRetainDays: realm.signingKeyRetainDays ?? 0,
  };
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '-';
}

const inputClass =
  'w-32 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/**
 * Scheduled rotation of the realm's signing key: how often, how long ahead
 * the next key is published, how long a replaced key stays, and what the
 * schedule does next.
 */
export default function SigningKeyRotationSettings({ realm }: Props) {
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();
  const scheduleKey = ['realm-signing-key-rotation', realm.name];
  const { data: schedule } = useQuery({
    queryKey: scheduleKey,
    queryFn: () => getSigningKeyRotation(realm.name),
  });

  const [form, setForm] = useState(() => seedFromRealm(realm));
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const save = useMutation({
    mutationFn: () => updateRealm(realm.name, form),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realm.name] });
      queryClient.invalidateQueries({ queryKey: scheduleKey });
      queryClient.invalidateQueries({
        queryKey: ['realm-signing-keys', realm.name],
      });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  const on = form.signingKeyRotationDays > 0;

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 border-t border-line pt-6"
    >
      <div>
        <h3 className="text-base font-semibold text-fg">Scheduled rotation</h3>
        <p className="mt-1 text-sm text-subtle">
          The realm gets a new signing key on a schedule. The next key is
          published in the JWKS and SAML metadata before it signs anything, and
          a replaced key stays published until every token it signed has
          expired, then it is retired. Clients that pick the key by its kid, as
          OpenID Connect requires, follow without any change.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
        <div>
          <label
            htmlFor="signingKeyRotationDays"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Rotate every (days)
          </label>
          <input
            id="signingKeyRotationDays"
            type="number"
            min={0}
            max={3650}
            value={form.signingKeyRotationDays}
            onChange={(e) =>
              setForm({
                ...form,
                signingKeyRotationDays: Number(e.target.value),
              })
            }
            className={inputClass}
          />
          <p className="mt-1 text-xs text-subtle">
            0 turns scheduled rotation off. 90 for new realms.
          </p>
        </div>
        <div>
          <label
            htmlFor="signingKeyPrePublishHours"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Publish ahead (hours)
          </label>
          <input
            id="signingKeyPrePublishHours"
            type="number"
            min={0}
            max={720}
            value={form.signingKeyPrePublishHours}
            onChange={(e) =>
              setForm({
                ...form,
                signingKeyPrePublishHours: Number(e.target.value),
              })
            }
            className={inputClass}
          />
          <p className="mt-1 text-xs text-subtle">
            How long clients see the next key before it signs. Default: 24.
          </p>
        </div>
        <div>
          <label
            htmlFor="signingKeyRetainDays"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            Keep replaced keys (days)
          </label>
          <input
            id="signingKeyRetainDays"
            type="number"
            min={0}
            max={3650}
            value={form.signingKeyRetainDays}
            onChange={(e) =>
              setForm({ ...form, signingKeyRetainDays: Number(e.target.value) })
            }
            className={inputClass}
          />
          <p className="mt-1 text-xs text-subtle">
            0 = automatic
            {schedule
              ? ` (${schedule.effectiveRetainDays} days for this realm)`
              : ''}
            . Never less than the longest token and session lifetime.
          </p>
        </div>
      </div>

      {schedule && (
        <dl className="grid grid-cols-1 gap-2 rounded-md bg-sunken p-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-subtle">Next key published</dt>
            <dd className="text-fg" data-testid="next-publish">
              {schedule.rotationDays > 0 || schedule.nextPublishAt
                ? when(schedule.nextPublishAt)
                : 'Rotation is off'}
            </dd>
          </div>
          <div>
            <dt className="text-subtle">Next key signs from</dt>
            <dd className="text-fg" data-testid="next-activation">
              {when(schedule.nextActivationAt)}
            </dd>
          </div>
          <div>
            <dt className="text-subtle">Replaced keys kept</dt>
            <dd className="text-fg">
              {schedule.rotationDays > 0
                ? `${schedule.effectiveRetainDays} days`
                : 'Until retired by hand'}
            </dd>
          </div>
        </dl>
      )}

      <MutationStatusBanner
        mutation={save}
        successMessage={
          on ? 'Rotation schedule saved.' : 'Scheduled rotation turned off.'
        }
        errorFallback="The rotation settings could not be saved."
      />

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={!canManageServer || save.isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {save.isPending ? 'Saving...' : 'Save rotation settings'}
        </button>
      </div>
    </form>
  );
}
