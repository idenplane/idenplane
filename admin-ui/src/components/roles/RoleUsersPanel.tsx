import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getDirectRoleUsers } from '../../api/roles';
import { useFormat, useT } from '../../i18n';
import PaginationControls from '../PaginationControls';
import { EmptyState, Ltr, QueryState } from '../ui';

const PAGE_SIZE = 20;

export default function RoleUsersPanel({
  realmName,
  roleName,
}: {
  realmName: string;
  roleName: string;
}) {
  const { t } = useT('roles');
  const format = useFormat();
  const [page, setPage] = useState(0);
  const query = useQuery({
    queryKey: ['roleUsers', realmName, roleName, page],
    queryFn: () =>
      getDirectRoleUsers(realmName, roleName, page * PAGE_SIZE, PAGE_SIZE),
    meta: { feedback: 'local' },
  });
  const users = query.data?.users ?? [];
  const total = query.data?.total ?? 0;
  const pages = Math.ceil(total / PAGE_SIZE);

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-fg">
        {t('users.heading', { role: roleName })}
      </h3>
      <p className="text-sm text-muted">{t('users.hint')}</p>
      <QueryState
        query={query}
        loading={t('users.loading')}
        failed={t('users.loadFailed')}
        notFound={t('users.notFound')}
        empty={!users.length && <EmptyState title={t('users.empty')} />}
      >
        <p className="text-sm text-muted">
          {t('users.total', { total: format.number(total) })}
        </p>
        <ul className="divide-y divide-line">
          {users.map((user) => (
            <li
              key={user.id}
              className="flex flex-wrap items-center gap-3 py-2 text-sm"
            >
              <Link
                className="font-medium text-accent hover:underline"
                to={`/console/realms/${encodeURIComponent(realmName)}/users/${encodeURIComponent(user.id)}`}
              >
                <Ltr>{user.username}</Ltr>
              </Link>
              {user.email && <Ltr className="text-muted">{user.email}</Ltr>}
            </li>
          ))}
        </ul>
      </QueryState>
      {(page > 0 || pages > 1) && (
        <PaginationControls
          page={page}
          totalPages={Math.max(page + 1, pages)}
          hasPrev={page > 0}
          hasNext={page + 1 < pages}
          onPageChange={setPage}
        />
      )}
    </section>
  );
}
