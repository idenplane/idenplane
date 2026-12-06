import { useState, type InputHTMLAttributes } from 'react';
import { useT } from '../i18n';

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

/** What the API returns in place of a stored secret (and accepts back as "keep"). */
export const SECRET_PLACEHOLDER = '••••••';

/**
 * A password or secret field with a show/hide button. Secrets read left to
 * right in every language, so the field is `dir="ltr"`, and the button sits at
 * its end (the right) in Arabic too.
 */
export default function PasswordInput(props: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const { t } = useT('layout');

  return (
    <div className="relative" dir="ltr">
      <input
        dir="ltr"
        {...props}
        type={visible ? 'text' : 'password'}
        className={`${props.className ?? ''} pe-10`}
        onFocus={(e) => {
          // A saved secret shows as the hidden-value marker. Select it on
          // focus so typing a new value replaces it instead of being appended
          // to it (which the API rejects).
          if (e.currentTarget.value === SECRET_PLACEHOLDER) e.currentTarget.select();
          props.onFocus?.(e);
        }}
      />
      <button
        type="button"
        onClick={() => setVisible(!visible)}
        className="absolute end-2 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:text-muted focus-visible:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent transition-all duration-150"
        aria-label={visible ? t('password.hide') : t('password.show')}
      >
        {visible ? (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.878 9.878L6.59 6.59m7.532 7.532l3.29 3.29M3 3l18 18" />
          </svg>
        ) : (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
        )}
      </button>
    </div>
  );
}
