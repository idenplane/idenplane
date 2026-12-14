import { useT } from '../i18n';

export default function PaginationControls({
  page,
  totalPages,
  onPageChange,
  hasNext,
  hasPrev,
}: {
  page: number;
  totalPages?: number;
  onPageChange: (newPage: number) => void;
  hasNext: boolean;
  hasPrev: boolean;
}) {
  const { t } = useT('upgrade');
  const { t: common } = useT('common');
  return (
    <nav aria-label={common('pagination.label')} className="flex items-center justify-between my-3">
      <button
        onClick={() => onPageChange(page - 1)}
        disabled={!hasPrev}
        className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50 disabled:hover:bg-surface"
      >
        {t('common:actions.previous')}
      </button>
      <span className="text-sm text-subtle" aria-live="polite">
        {totalPages === undefined
          ? common('pagination.page', { page: page + 1 })
          : t('history.page', { page: page + 1, pages: totalPages })}
      </span>
      <button
        onClick={() => onPageChange(page + 1)}
        disabled={!hasNext}
        className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50 disabled:hover:bg-surface"
      >
        {t('common:actions.next')}
      </button>
    </nav>
  );
}
