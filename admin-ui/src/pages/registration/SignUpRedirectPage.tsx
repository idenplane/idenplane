import { useEffect } from 'react';
import { useLocation, useParams } from 'react-router';
import { hostedSignUpUrl } from '../../utils/signUp';
import { useT } from '../../i18n';

/**
 * `/console/register/:realm`: a public entry that hands over to the hosted,
 * themed sign-up page (`GET /realms/{realm}/register`). That page is the one
 * sign-up implementation: CAPTCHA, terms, custom attributes and a CSP that
 * admits the CAPTCHA provider on that page only.
 */
export default function SignUpRedirectPage() {
  const { realm } = useParams<{ realm: string }>();
  const { t, rich } = useT('registration');
  const { search } = useLocation();
  const target = hostedSignUpUrl(realm, search);

  useEffect(() => {
    if (target) window.location.replace(target);
  }, [target]);

  if (!target) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-sunken px-4">
        <div className="w-full max-w-md rounded-xl border border-line bg-surface p-8 text-center shadow-sm">
          <h1 className="text-xl font-semibold text-fg">{t('signUp.invalidTitle')}</h1>
          <p className="mt-2 text-sm text-subtle">{t('signUp.invalidMessage')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-sunken px-4">
      <p className="text-sm text-subtle" role="status">
        {rich('signUp.opening', {
          link: (chunks) => (
            <a className="text-accent underline" href={target}>
              {chunks}
            </a>
          ),
        })}
      </p>
    </div>
  );
}
