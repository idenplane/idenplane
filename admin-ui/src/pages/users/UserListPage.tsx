import { useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import { getUsers, type UserListFilters } from '../../api/users';
import UserSearchFilters from '../../components/users/UserSearchFilters';
import { CanWrite } from '../../components/PermissionGate';
import { SectionHeader, Button, Card, Badge, QueryState, EmptyState, Icons, Ltr, cn } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

const PAGE_SIZE = 20;

export default function UserListPage() {
  const { t, rich } = useT('users');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<UserListFilters>({});
  const filtered = Object.values(filters).some(Boolean);

  const query = useQuery({
    queryKey: ['users', name, page, filters],
    queryFn: () => getUsers(name!, page, PAGE_SIZE, filters),
    enabled: !!name,
    meta: { feedback: 'local' },
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  const users = query.data?.users ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const realm = <Ltr className="font-medium">{name}</Ltr>;
  const strong = (n: number) => <span className="font-medium">{format.number(n)}</span>;

  return (
    <div>
      <SectionHeader
        title={t('list.title')}
        hint={
          total > 0
            ? rich('list.hintTotal', { realm, total: format.number(total) })
            : rich('list.hint', { realm })
        }
        action={
          <CanWrite>
            <Button
              icon={Icons.Plus}
              onClick={() => navigate(`/console/realms/${name}/users/create`)}
            >
              {t('list.create')}
            </Button>
          </CanWrite>
        }
      />

      <UserSearchFilters
        realmName={name!}
        onApply={(next) => {
          setFilters(next);
          setPage(1);
        }}
      />

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={!users.length && (
          <EmptyState icon={Icons.Users} title={filtered ? t('list.noMatch') : t('list.empty')} />
        )}
      >
        <Card padding="none">
          <table className="min-w-full divide-y divide-line" aria-label={t('list.title')}>
            <thead className="bg-sunken">
              <tr>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.username')}
                </th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.email')}
                </th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.name')}
                </th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.enabled')}
                </th>
                <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.created')}
                </th>
              </tr>
            </thead>
            <tbody
              className={cn('divide-y divide-line', query.isPlaceholderData && 'opacity-60')}
              aria-busy={query.isFetching}
            >
              {users.map((user) => (
                <tr
                  key={user.id}
                  onClick={() => navigate(`/console/realms/${name}/users/${user.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/console/realms/${name}/users/${user.id}`);
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={t('list.viewUser', { username: user.username })}
                  className="cursor-pointer hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {user.username}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {user.email}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {[user.firstName, user.lastName].filter(Boolean).join(' ') || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <Badge variant={user.enabled ? 'success' : 'neutral'} size="sm">
                      {user.enabled ? t('common:status.yes') : t('common:status.no')}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(user.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Pagination */}
          {totalPages > 1 && (
            <nav
              aria-label={t('list.pagination')}
              className="flex items-center justify-between border-t border-line px-6 py-3"
            >
              <p className="text-sm text-muted" aria-live="polite" aria-atomic="true">
                {rich('list.showing', {
                  count: total,
                  from: strong((page - 1) * PAGE_SIZE + 1),
                  to: strong(Math.min(page * PAGE_SIZE, total)),
                  total: strong(total),
                })}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1 || query.isPlaceholderData}
                  aria-label={t('list.previousPage')}
                >
                  {t('common:actions.previous')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages || query.isPlaceholderData}
                  aria-label={t('list.nextPage')}
                >
                  {t('common:actions.next')}
                </Button>
              </div>
            </nav>
          )}
        </Card>
      </QueryState>
    </div>
  );
}
