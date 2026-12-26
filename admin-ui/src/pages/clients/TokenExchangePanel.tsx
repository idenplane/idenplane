import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getClients, updateClient } from '../../api/clients';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { Alert, Button, QueryState } from '../../components/ui';
import { useFormError } from './useFormError';
import type { Client } from '../../types';
import { useT } from '../../i18n';

const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';

/**
 * Token exchange (RFC 8693) for a client: whether it may use the grant, and
 * which clients of the realm it may exchange an access token for a token to
 * (its audiences; none by default). Only a confidential client may exchange.
 */
export default function TokenExchangePanel({
  realm,
  client,
  canWrite,
}: {
  realm: string;
  client: Client;
  canWrite: boolean;
}) {
  const { t } = useT('clients');
  const queryClient = useQueryClient();
  const notify = useNotify();
  const confidential = client.clientType === 'CONFIDENTIAL';
  const [enabled, setEnabled] = useState(
    (client.grantTypes ?? []).includes(TOKEN_EXCHANGE_GRANT),
  );
  const [audiences, setAudiences] = useState<string[]>(
    client.tokenExchangeAudiences ?? [],
  );

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', realm],
    queryFn: () => getClients(realm),
    enabled: confidential,
  });
  const candidates = (query.data ?? [])
    .map((c) => c.clientId)
    .filter((id) => id !== client.clientId)
    .sort();
  // An audience whose client was deleted stays listed until it is unticked.
  const listed = [
    ...candidates,
    ...audiences.filter((a) => !candidates.includes(a)),
  ];

  const mutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => {
      const others = (client.grantTypes ?? []).filter(
        (g) => g !== TOKEN_EXCHANGE_GRANT,
      );
      return updateClient(realm, client.id, {
        grantTypes: enabled ? [...others, TOKEN_EXCHANGE_GRANT] : others,
        tokenExchangeAudiences: enabled ? audiences : [],
      });
    },
    onSuccess: () => {
      notify('success', ['clients', 'tokenExchange.saved']);
      queryClient.invalidateQueries({ queryKey: ['client', realm] });
      queryClient.invalidateQueries({ queryKey: ['clients', realm] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite && confidential && (!enabled || query.isSuccess))
      mutation.mutate();
  }

  function toggleAudience(id: string, on: boolean) {
    setAudiences((list) =>
      on ? [...list.filter((a) => a !== id), id] : list.filter((a) => a !== id),
    );
  }

  const feedback = useFormError(mutation.error);
  return (
    <form
      id={feedback.formId}
      onSubmit={handleSubmit}
      aria-labelledby="token-exchange-heading"
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div>
        <h2
          id="token-exchange-heading"
          className="text-lg font-semibold text-fg"
        >
          {t('tokenExchange.title')}
        </h2>
        <p className="mt-1 text-sm text-subtle">
          {t('tokenExchange.description')}
        </p>
      </div>

      {!confidential ? (
        <p className="text-sm text-muted">
          {t('tokenExchange.confidentialOnly')}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="token-exchange-enabled"
              {...feedback.field('grantTypes')}
              checked={enabled}
              disabled={!canWrite || mutation.isPending}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="token-exchange-enabled"
              className="text-sm font-medium text-muted"
            >
              {t('tokenExchange.allow')}
            </label>
          </div>

          {enabled && (
            <fieldset
              tabIndex={-1}
              {...feedback.field('tokenExchangeAudiences')}
            >
              <legend className="mb-1.5 block text-sm font-medium text-muted">
                {t('tokenExchange.audiences')}
              </legend>
              <QueryState
                query={query}
                loading={t('common:status.loading')}
                failed={t('list.loadFailed')}
                empty={
                  !listed.length && (
                    <p className="text-sm text-subtle">
                      {t('tokenExchange.noOtherClients')}
                    </p>
                  )
                }
              >
                <div className="max-h-60 space-y-2 overflow-y-auto">
                  {listed.map((id) => (
                    <div key={id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id={`token-exchange-audience-${id}`}
                        checked={audiences.includes(id)}
                        disabled={!canWrite || mutation.isPending}
                        onChange={(e) => toggleAudience(id, e.target.checked)}
                        className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                      />
                      <label
                        htmlFor={`token-exchange-audience-${id}`}
                        className="font-mono text-sm text-muted"
                      >
                        {id}
                      </label>
                    </div>
                  ))}
                </div>
              </QueryState>
              {audiences.length === 0 && (
                <p className="mt-2 text-xs text-subtle">
                  {t('tokenExchange.noAudience')}
                </p>
              )}
            </fieldset>
          )}

          {feedback.error && (
            <Alert id={feedback.id}>{feedback.error.message}</Alert>
          )}
          <div className="flex justify-end">
            <Button
              type="submit"
              disabled={!canWrite || (enabled && !query.isSuccess)}
              loading={mutation.isPending}
            >
              {t('tokenExchange.save')}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
