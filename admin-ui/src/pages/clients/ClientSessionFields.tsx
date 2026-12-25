import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';
import type { RedirectUriProblem } from '../../utils/redirectUris';
import type { useFormError } from './useFormError';

const levels = [
  'urn:idenplane:acr:password',
  'urn:idenplane:acr:mfa',
  'urn:idenplane:acr:webauthn',
];

interface SessionFields {
  postLogoutRedirectUris: string;
  requiredAcr: string;
  stepUpCacheDuration: string;
}

interface Props {
  value: SessionFields;
  storedAcr?: string | null;
  storedDuration?: number;
  onChange: (change: Partial<SessionFields>) => void;
  problems: RedirectUriProblem[];
  field: ReturnType<typeof useFormError>['field'];
}

export default function ClientSessionFields({
  value,
  storedAcr,
  storedDuration,
  onChange,
  problems,
  field,
}: Props) {
  const { t, rich } = useT('clients');
  // The API has accepted any integer. An older negative value must not block an unrelated save.
  const legacyDuration =
    storedDuration !== undefined &&
    storedDuration < 0 &&
    String(storedDuration) === value.stepUpCacheDuration;
  const input =
    'w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
  const label = 'mb-1.5 block text-sm font-medium text-muted';
  return (
    <>
      <div>
        <label className={label} htmlFor="field-client-postLogoutRedirectUris">
          {t('session.logout')}
        </label>
        <textarea
          className={input + ' font-mono'}
          id="field-client-postLogoutRedirectUris"
          name="postLogoutRedirectUris"
          dir="ltr"
          rows={3}
          value={value.postLogoutRedirectUris}
          onChange={(e) => onChange({ postLogoutRedirectUris: e.target.value })}
          aria-invalid={problems.length > 0}
          aria-describedby={problems.length ? 'logout-problems' : 'logout-hint'}
          {...field('postLogoutRedirectUris')}
        />
        <p className="mt-1 text-xs text-subtle" id="logout-hint">
          {t('session.logoutHint')}
        </p>
        {problems.length > 0 && (
          <ul
            id="logout-problems"
            role="alert"
            className="mt-2 rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {problems.map((problem, i) => (
              <li key={i}>
                {rich(`redirectUris.${problem.reason}`, {
                  uri: <Ltr>{problem.uri}</Ltr>,
                })}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="field-client-requiredAcr">
            {t('session.acr')}
          </label>
          <select
            id="field-client-requiredAcr"
            name="requiredAcr"
            className={input}
            dir={value.requiredAcr ? 'ltr' : undefined}
            value={value.requiredAcr}
            onChange={(e) => onChange({ requiredAcr: e.target.value })}
            {...field('requiredAcr')}
          >
            <option value="">{t('session.none')}</option>
            {storedAcr && !levels.includes(storedAcr) && (
              <option dir="ltr" value={storedAcr}>
                {storedAcr}
              </option>
            )}
            {levels.map((level) => (
              <option dir="ltr" key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-subtle">{t('session.acrHint')}</p>
        </div>
        <div>
          <label className={label} htmlFor="field-client-stepUpCacheDuration">
            {t('session.duration')}
          </label>
          <input
            id="field-client-stepUpCacheDuration"
            name="stepUpCacheDuration"
            className={input}
            type="number"
            dir="ltr"
            min={legacyDuration ? storedDuration : 0}
            max={2147483647}
            required
            step={1}
            value={value.stepUpCacheDuration}
            onChange={(e) => onChange({ stepUpCacheDuration: e.target.value })}
            {...field('stepUpCacheDuration')}
          />
          <p className="mt-1 text-xs text-subtle">
            {t('session.durationHint')}
          </p>
        </div>
      </div>
    </>
  );
}
