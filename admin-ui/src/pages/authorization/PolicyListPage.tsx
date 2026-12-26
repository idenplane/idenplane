import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getPolicies } from '../../api/authorization';
import { EmptyState, QueryState } from '../../components/ui';
import { CanWrite } from '../../components/PermissionGate';
import DecisionTestPanel from './DecisionTestPanel';
import { conditionSummary } from './policyForm';
import { useFormat, useT } from '../../i18n';

export default function PolicyListPage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('authorization');
  const format = useFormat();

  const query = useQuery({
    queryKey: ['policies', name],
    queryFn: () => getPolicies(name!),
    enabled: !!name,
    meta: { feedback: 'local' },
  });
  const policies = query.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
        <CanWrite>
          <Link
            to={`/console/realms/${name}/authorization-policies/new`}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </Link>
        </CanWrite>
      </div>

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={policies.length === 0 && <EmptyState title={t('list.empty')} />}
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.name')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.effect')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.priority')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.client')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.conditions')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.status')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {policies.map((policy) => {
                const conditionsSnippet = conditionSummary(policy);
                return (
                  <tr key={policy.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4">
                      <Link
                        to={`/console/realms/${name}/authorization-policies/${policy.id}`}
                        className="font-medium text-accent hover:text-accent"
                      >
                        {policy.name}
                      </Link>
                      {policy.description && (
                        <p className="mt-0.5 text-xs text-subtle">
                          {policy.description}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          policy.effect === 'ALLOW'
                            ? 'bg-success-soft text-success-fg'
                            : 'bg-danger-soft text-danger-fg'
                        }`}
                      >
                        {policy.effect === 'ALLOW'
                          ? t('effect.allow')
                          : t('effect.deny')}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      {format.number(policy.priority)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      {policy.clientId ? (
                        <code className="font-mono text-xs">
                          {policy.clientId}
                        </code>
                      ) : (
                        t('list.allClients')
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm text-subtle">
                      <code className="block max-w-xs truncate font-mono text-xs">
                        {conditionsSnippet.length > 80
                          ? conditionsSnippet.slice(0, 80) + '…'
                          : conditionsSnippet}
                      </code>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          policy.enabled
                            ? 'bg-success-soft text-success-fg'
                            : 'bg-sunken text-muted'
                        }`}
                      >
                        {policy.enabled
                          ? t('common:status.enabled')
                          : t('common:status.disabled')}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </QueryState>

      <CanWrite>
        {name && <DecisionTestPanel key={name} realm={name} />}
      </CanWrite>
    </div>
  );
}
