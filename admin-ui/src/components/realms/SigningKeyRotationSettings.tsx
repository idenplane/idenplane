import { useFormSeed } from '../../hooks/useFormSeed';
import { useRealmSettings } from './useRealmSettings';
import { QueryState } from '../ui';
import { useQuery } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { getSigningKeyRotation } from '../../api/realms';
import { useT, useFormat } from '../../i18n';

type Props = { realm: Realm };

function seedFromRealm(realm: Realm) {
  return {
    signingKeyRotationDays: realm.signingKeyRotationDays ?? 0,
    signingKeyPrePublishHours: realm.signingKeyPrePublishHours ?? 24,
    signingKeyRetainDays: realm.signingKeyRetainDays ?? 0,
  };
}

const inputClass =
  'w-32 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/**
 * Scheduled rotation of the realm's signing key: how often, how long ahead
 * the next key is published, how long a replaced key stays, and what the
 * schedule does next.
 */
export default function SigningKeyRotationSettings({ realm }: Props) {
  const { t } = useT('realms');
  const format = useFormat();
  const when = (iso: string | null): string =>
    iso ? format.dateTime(iso) : '-';
  const scheduleKey = ['realm-signing-key-rotation', realm.name];
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: scheduleKey,
    queryFn: () => getSigningKeyRotation(realm.name),
  });

  const schedule = query.data;
  const [form, setForm] = useFormSeed(realm, seedFromRealm);
  const { formProps, field, footer } = useRealmSettings(
    realm.name,
    'rotation',
    form,
  );

  return (
    <form {...formProps} className="space-y-4 border-t border-line pt-6">
      <div>
        <h3 className="text-base font-semibold text-fg">
          {t('rotation.title')}
        </h3>
        <p className="mt-1 text-sm text-subtle">{t('rotation.description')}</p>
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
        <div>
          <label
            htmlFor="signingKeyRotationDays"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('rotation.rotateEvery')}
          </label>
          <input
            id="signingKeyRotationDays"
            type="number"
            min={0}
            max={3650}
            {...field('signingKeyRotationDays')}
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
            {t('rotation.rotateEveryHint')}
          </p>
        </div>
        <div>
          <label
            htmlFor="signingKeyPrePublishHours"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('rotation.publishAhead')}
          </label>
          <input
            id="signingKeyPrePublishHours"
            type="number"
            min={0}
            max={720}
            {...field('signingKeyPrePublishHours')}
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
            {t('rotation.publishAheadHint')}
          </p>
        </div>
        <div>
          <label
            htmlFor="signingKeyRetainDays"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('rotation.retain')}
          </label>
          <input
            id="signingKeyRetainDays"
            type="number"
            min={0}
            max={3650}
            {...field('signingKeyRetainDays')}
            value={form.signingKeyRetainDays}
            onChange={(e) =>
              setForm({ ...form, signingKeyRetainDays: Number(e.target.value) })
            }
            className={inputClass}
          />
          <p className="mt-1 text-xs text-subtle">
            {schedule && !query.isError
              ? t('rotation.retainHintDays', {
                  count: schedule.effectiveRetainDays,
                })
              : t('rotation.retainHint')}
          </p>
        </div>
      </div>

      <QueryState
        query={query}
        loading={t('rotation.loading')}
        failed={t('rotation.loadFailed')}
        notFound={t('rotation.notFound')}
      >
        {schedule && (
          <dl className="grid grid-cols-1 gap-2 rounded-md bg-sunken p-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-subtle">{t('rotation.nextPublished')}</dt>
              <dd className="text-fg" data-testid="next-publish">
                {schedule.rotationDays > 0 || schedule.nextPublishAt
                  ? when(schedule.nextPublishAt)
                  : t('rotation.off')}
              </dd>
            </div>
            <div>
              <dt className="text-subtle">{t('rotation.nextSigns')}</dt>
              <dd className="text-fg" data-testid="next-activation">
                {when(schedule.nextActivationAt)}
              </dd>
            </div>
            <div>
              <dt className="text-subtle">{t('rotation.replacedKept')}</dt>
              <dd className="text-fg">
                {schedule.rotationDays > 0
                  ? t('rotation.days', { count: schedule.effectiveRetainDays })
                  : t('rotation.untilRetired')}
              </dd>
            </div>
          </dl>
        )}
      </QueryState>
      {footer}
    </form>
  );
}
