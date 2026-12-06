import { useT } from '../i18n';

/** Shown while a page's code chunk loads. */
export default function PageFallback() {
  const { t } = useT('layout');
  return (
    <div role="status" aria-live="polite" className="py-10 text-center text-sm text-subtle">
      {t('pageFallback.loading')}
    </div>
  );
}
