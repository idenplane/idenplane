import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createInitialAccessToken,
  deleteInitialAccessToken,
  getInitialAccessTokens,
  type CreatedInitialAccessToken,
  type InitialAccessToken,
} from '../../api/initialAccessTokens';
import { getRealmByName } from '../../api/realms';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';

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
  const { t, rich } = useT('clients');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const queryClient = useQueryClient();
  const [expiration, setExpiration] = useState(86400);
  const [count, setCount] = useState(1);
  const [created, setCreated] = useState<CreatedInitialAccessToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<InitialAccessToken | null>(null);

  const { data: realm } = useQuery({
    queryKey: ['realm', name],
    queryFn: () => getRealmByName(name!),
    enabled: !!name,
  });

  const { data: tokens, isLoading, error } = useQuery({
    queryKey: ['initial-access-tokens', name],
    queryFn: () => getInitialAccessTokens(name!),
    enabled: !!name,
  });

  const createMutation = useMutation({
    mutationFn: () => createInitialAccessToken(name!, { expiration, count }),
    onSuccess: (token) => {
      setCreated(token);
      setCopied(false);
      queryClient.invalidateQueries({ queryKey: ['initial-access-tokens', name] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => deleteInitialAccessToken(name!, id),
    onSuccess: () => {
      setRevoking(null);
      queryClient.invalidateQueries({ queryKey: ['initial-access-tokens', name] });
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    createMutation.mutate();
  }

  function handleCopy() {
    if (!created) return;
    navigator.clipboard.writeText(created.token).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-fg">{t('iat.title')}</h1>
        <p className="mt-1 text-sm text-subtle">
          {rich('iat.description', { header: <code>Authorization: Bearer &lt;token&gt;</code> })}
        </p>
      </div>

      {realm && !realm.clientRegistrationEnabled && (
        <div role="status" className="rounded-md bg-warning-soft p-4 text-sm text-warning-fg">
          {rich('iat.registrationOff', {
            link: (chunks) => (
              <Link to={`/console/realms/${name}`} className="underline">
                {chunks}
              </Link>
            ),
          })}
        </div>
      )}

      {canWrite && (
        <form
          onSubmit={handleCreate}
          className="flex flex-wrap items-end gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm"
        >
          <div>
            <label htmlFor="iat-expiration" className="mb-1.5 block text-sm font-medium text-muted">
              {t('iat.expiresAfter')}
            </label>
            <select
              id="iat-expiration"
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
            <label htmlFor="iat-count" className="mb-1.5 block text-sm font-medium text-muted">
              {t('iat.registrations')}
            </label>
            <input
              id="iat-count"
              type="number"
              min={1}
              max={1000}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className={inputClass}
            />
          </div>
          <button
            type="submit"
            disabled={createMutation.isPending || count < 1 || count > 1000}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {createMutation.isPending ? t('iat.creating') : t('iat.create')}
          </button>
          {createMutation.isError && (
            <p role="alert" className="w-full text-sm text-danger-fg">
              {t('iat.createFailed')}
            </p>
          )}
        </form>
      )}

      {created && (
        <div className="space-y-2 rounded-lg border border-warning-soft bg-warning-soft p-4">
          <p className="text-sm font-semibold text-warning-fg">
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
            <button
              type="button"
              onClick={handleCopy}
              className="rounded-md border border-warning-soft bg-surface px-3 py-2 text-sm font-medium text-warning-fg hover:bg-warning-soft"
            >
              {copied ? t('iat.copied') : t('common:actions.copy')}
            </button>
          </div>
          <button type="button" onClick={() => setCreated(null)} className="text-xs text-warning-fg underline">
            {t('common:actions.dismiss')}
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
          {t('iat.loadFailed', { message: getErrorMessage(error) })}
        </div>
      )}

      {isLoading ? (
        <div className="text-subtle">{t('iat.loading')}</div>
      ) : !tokens || tokens.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          {t('iat.empty')}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('iat.columns.created')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('iat.columns.expires')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('iat.columns.remaining')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('iat.columns.status')}</th>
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
                          usable ? 'bg-success-soft text-success-fg' : 'bg-sunken text-muted'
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
      )}

      <ConfirmDialog
        isOpen={revoking !== null}
        title={t('iat.revokeDialog.title')}
        message={t('iat.revokeDialog.message')}
        confirmText={t('iat.revoke')}

        confirmDisabled={revokeMutation.isPending}
        onConfirm={() => revoking && revokeMutation.mutate(revoking.id)}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
