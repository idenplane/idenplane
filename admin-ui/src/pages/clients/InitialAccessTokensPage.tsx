import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createInitialAccessToken,
  deleteInitialAccessToken,
  getInitialAccessTokens,
  type InitialAccessToken,
} from '../../api/initialAccessTokens';
import { getRealmByName } from '../../api/realms';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { Alert, Button, EmptyState, QueryState } from '../../components/ui';
import { useFormError } from './useFormError';
import CopyValue from './CopyValue';

const EXPIRATION_OPTIONS = [3600, 86400, 7 * 86400, 30 * 86400];

const inputClass =
  'w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/**
 * Initial access tokens for dynamic client registration (RFC 7591): each is
 * good for a number of registrations until it expires. The token itself is
 * shown once, when it is created.
 */
export default function InitialAccessTokensPage() {
  const { name } = useParams<{ name: string }>();
  return name ? <InitialAccessTokens key={name} name={name} /> : null;
}

function InitialAccessTokens({ name }: { name: string }) {
  const { t, rich } = useT('clients');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const queryClient = useQueryClient();
  const [expiration, setExpiration] = useState(86400);
  const [count, setCount] = useState(1);
  const notify = useNotify();
  const [revoking, setRevoking] = useState<InitialAccessToken | null>(null);

  const realmQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['realm', name],
    queryFn: () => getRealmByName(name),
  });

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['initial-access-tokens', name],
    queryFn: () => getInitialAccessTokens(name),
  });

  const createMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => createInitialAccessToken(name, { expiration, count }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['initial-access-tokens', name],
      });
    },
  });

  const feedback = useFormError(createMutation.error);
  const created = createMutation.data;
  const realm = realmQuery.data;
  const tokens = query.data ?? [];
  const revokeMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (id: string) => deleteInitialAccessToken(name, id),
    onSuccess: (_, id) => {
      if (created?.id === id) createMutation.reset();
      notify('success', ['clients', 'iat.revoked']);
      queryClient.invalidateQueries({
        queryKey: ['initial-access-tokens', name],
      });
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (canWrite && !created) createMutation.mutate();
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-fg">{t('iat.title')}</h1>
        <p className="mt-1 text-sm text-subtle">
          {rich('iat.description', {
            header: <code>Authorization: Bearer &lt;token&gt;</code>,
          })}
        </p>
      </div>

      <QueryState
        query={realmQuery}
        loading={t('common:status.loading')}
        failed={t('common:errors.loadFailed')}
        notFound={t('common:errors.realmMissing')}
      >
        {realm && !realm.clientRegistrationEnabled && (
          <div
            role="status"
            className="rounded-md bg-warning-soft p-4 text-sm text-warning-fg"
          >
            {rich('iat.registrationOff', {
              link: (chunks) => (
                <Link to={`/console/realms/${name}`} className="underline">
                  {chunks}
                </Link>
              ),
            })}
          </div>
        )}
      </QueryState>
      {canWrite && (
        <form
          id={feedback.formId}
          onSubmit={handleCreate}
          className="flex flex-wrap items-end gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm"
        >
          <div>
            <label
              htmlFor="iat-expiration"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('iat.expiresAfter')}
            </label>
            <select
              id="iat-expiration"
              {...feedback.field('expiration')}
              disabled={createMutation.isPending}
              value={expiration}
              onChange={(e) => setExpiration(Number(e.target.value))}
              className={inputClass}
            >
              {EXPIRATION_OPTIONS.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {format.duration(seconds, 'long')}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="iat-count"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('iat.registrations')}
            </label>
            <input
              id="iat-count"
              {...feedback.field('count')}
              disabled={createMutation.isPending}
              type="number"
              min={1}
              max={1000}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className={inputClass}
            />
          </div>
          <Button
            type="submit"
            loading={createMutation.isPending}
            disabled={!!created || count < 1 || count > 1000}
          >
            {t('iat.create')}
          </Button>
          {feedback.error && (
            <Alert id={feedback.id} title={t('iat.createFailed')}>
              {feedback.error.message}
            </Alert>
          )}
        </form>
      )}

      {created && (
        <div className="space-y-2 rounded-lg border border-warning-soft bg-warning-soft p-4">
          <p role="status" className="text-sm font-semibold text-warning-fg">
            {t('iat.copyNow')}
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label={t('iat.newToken')}
              dir="ltr"
              value={created.token}
              className="flex-1 rounded-md border border-warning-soft bg-surface px-3 py-2 font-mono text-sm text-fg focus:outline-none"
            />
            <CopyValue value={created.token} />
          </div>
          <button
            type="button"
            onClick={createMutation.reset}
            className="text-xs text-warning-fg underline"
          >
            {t('common:actions.dismiss')}
          </button>
        </div>
      )}

      <QueryState
        query={query}
        loading={t('iat.loading')}
        failed={t('iat.failed')}
        empty={!tokens.length && <EmptyState title={t('iat.empty')} />}
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('iat.columns.created')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('iat.columns.expires')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('iat.columns.remaining')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('iat.columns.status')}
                </th>
                <th className="px-6 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {tokens.map((token) => {
                const usable = !token.expired && token.remainingCount > 0;
                return (
                  <tr key={token.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {format.dateTime(token.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {format.dateTime(token.expiresAt)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      {t('iat.remainingOf', {
                        remaining: format.number(token.remainingCount),
                        total: format.number(token.count),
                      })}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          usable
                            ? 'bg-success-soft text-success-fg'
                            : 'bg-sunken text-muted'
                        }`}
                      >
                        {token.expired
                          ? t('iat.status.expired')
                          : token.remainingCount > 0
                            ? t('iat.status.active')
                            : t('iat.status.usedUp')}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => setRevoking(token)}
                          className="text-danger-fg hover:underline"
                        >
                          {t('iat.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </QueryState>

      <ConfirmDialog
        isOpen={revoking !== null}
        title={t('iat.revokeDialog.title')}
        message={t('iat.revokeDialog.message')}
        confirmText={t('iat.revoke')}

        onConfirm={() => revokeMutation.mutateAsync(revoking!.id)}
        onClose={() => setRevoking(null)}
      />
    </div>
  );
}
