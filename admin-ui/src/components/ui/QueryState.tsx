import type { ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useT } from '../../i18n';
import { Alert } from './Alert';
import { Button } from './Button';

interface QueryStateProps {
  query: Pick<UseQueryResult, 'data' | 'error' | 'isError' | 'isPending' | 'isFetching' | 'isPlaceholderData' | 'refetch'>;
  loading?: string;
  failed?: string;
  notFound?: string;
  empty?: ReactNode;
  children?: ReactNode;
}

export function QueryState({ query, loading, failed, notFound, empty, children }: QueryStateProps) {
  const { t } = useT('common');
  if (query.isPending || (query.isPlaceholderData && empty)) {
    return <div role="status" className="py-12 text-center text-subtle">{loading ?? t('status.loading')}</div>;
  }
  const failure = query.isError ? normalizeApiError(query.error) : null;
  if (failure && isAuthInterruption(query.error)) {
    return <Button onClick={() => void query.refetch()}>{t('actions.retry')}</Button>;
  }
  if (notFound && failure?.kind === 'notFound') return <Alert>{notFound}</Alert>;

  // Preserve the child tree (including edited forms) during transient failures.
  // A refusal or removal invalidates the previously visible data.
  const stale = failure && query.data != null &&
    !['unauthorized', 'forbidden', 'notFound'].includes(failure.kind);
  return (
    <>
      {failure && (
        <Alert title={stale ? t('errors.refresh') : failed ?? t('errors.loadFailed')}>
          <p>{failure.message}</p>
          <Button
            className="mt-2"
            size="sm"
            variant="secondary"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t('actions.retry')}
          </Button>
        </Alert>
      )}
      {failure ? stale && !empty && children : empty || children}
    </>
  );
}
