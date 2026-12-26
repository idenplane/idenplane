/**
 * SetupWizardRoute — the `/console/setup` page.
 *
 * Mounted inside ProtectedRoute, so the admin signs in first. It asks the
 * server whether setup is still open (the wizard API is super-admin only and
 * refuses writes once setup is completed or skipped), and only then shows the
 * wizard. A finished setup shows a short notice with a link to the console
 * instead of the form.
 */

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { isAxiosError } from 'axios';
import type { ReactNode } from 'react';
import { getWizardState, getWizardStatus } from '../../api/wizard';
import { WizardProvider } from '../../context/WizardContext';
import { QueryState } from '../../components/ui';
import SetupWizardPage from './SetupWizardPage';
import { useT } from '../../i18n';

function Notice({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useT('setup-wizard');
  return (
    <div className="flex min-h-screen items-center justify-center bg-sunken px-4">
      <div className="mx-auto w-full max-w-lg rounded-lg bg-surface p-8 text-center shadow-lg">
        <h1 className="text-2xl font-bold text-fg">{title}</h1>
        <div className="mt-2 text-sm text-subtle">{children}</div>
        <Link
          to="/console"
          className="mt-6 inline-block rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
        >
          {t('route.goToConsole')}
        </Link>
      </div>
    </div>
  );
}

export default function SetupWizardRoute() {
  const { t } = useT('setup-wizard');
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['setup-wizard', 'status'],
    queryFn: async () => {
      const status = await getWizardStatus();
      if (status.wizardCompleted || status.wizardSkipped) {
        return {
          completed: status.wizardCompleted,
          skipped: status.wizardSkipped,
          draft: null,
        };
      }
      const draft = await getWizardState();
      return { completed: draft.completed, skipped: draft.skipped, draft };
    },
    gcTime: 0,
  });

  const { data, error } = query;

  if (error && !data) {
    const forbidden = isAxiosError(error) && error.response?.status === 403;
    return (
      <Notice
        title={
          forbidden ? t('route.forbiddenTitle') : t('route.unavailableTitle')
        }
      >
        <QueryState
          query={query}
          failed={
            forbidden ? t('route.forbiddenBody') : t('route.unavailableBody')
          }
        />
      </Notice>
    );
  }

  return (
    <QueryState
      query={query}
      loading={t('common:status.loading')}
      failed={t('route.unavailableTitle')}
    >
      {data &&
        (!data.draft || data.completed || data.skipped ? (
          <Notice title={t('route.completeTitle')}>
            {data.completed ? t('route.completedBody') : t('route.skippedBody')}{' '}
            {t('route.manageHint')}
          </Notice>
        ) : (
          <WizardProvider initialState={data.draft}>
            <SetupWizardPage />
          </WizardProvider>
        ))}
    </QueryState>
  );
}
