import { useId, useState } from 'react';
import { LANGUAGES, isLanguageLoaded, setLanguage, useT, type Language } from '../i18n';
import { Icons, cn } from './ui';

/**
 * English / العربية. Switching loads the language's strings (and font) on
 * first use, saves the choice in localStorage and flips `<html dir>`; no
 * reload. Each option is labelled in its own language.
 */
export default function LanguageSwitch({ className }: { className?: string }) {
  const { t, lang } = useT('layout');
  const id = useId();
  const [loading, setLoading] = useState<Language | null>(null);
  const [failed, setFailed] = useState(false);

  async function choose(next: Language) {
    setFailed(false);
    if (!isLanguageLoaded(next)) setLoading(next);
    try {
      await setLanguage(next);
    } catch {
      setFailed(true);
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className={cn('inline-flex items-center gap-1.5', className)}>
      <label htmlFor={id} className="sr-only">
        {t('language.label')}
      </label>
      <Icons.Globe className="h-4 w-4 text-subtle" />
      <select
        id={id}
        value={loading ?? lang}
        onChange={(e) => void choose(e.target.value as Language)}
        disabled={loading !== null}
        aria-describedby={failed ? `${id}-error` : undefined}
        className="h-9 cursor-pointer rounded-lg border border-line-strong bg-surface ps-2.5 pe-7 text-[13px] font-medium text-fg outline-none transition-colors hover:bg-hover focus-visible:shadow-[var(--shadow-focus)] disabled:cursor-wait disabled:opacity-60"
      >
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code} lang={l.code} dir={l.dir}>
            {l.label}
          </option>
        ))}
      </select>
      {failed && (
        <span id={`${id}-error`} role="alert" className="text-xs text-danger-fg">
          {t('language.loadFailed')}
        </span>
      )}
    </div>
  );
}
