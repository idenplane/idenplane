import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getClients, updateClient } from '../../api/clients';
import type { Client } from '../../types';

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
  const queryClient = useQueryClient();
  const confidential = client.clientType === 'CONFIDENTIAL';
  const [enabled, setEnabled] = useState(
    (client.grantTypes ?? []).includes(TOKEN_EXCHANGE_GRANT),
  );
  const [audiences, setAudiences] = useState<string[]>(
    client.tokenExchangeAudiences ?? [],
  );

  const { data: clients } = useQuery({
    queryKey: ['clients', realm],
    queryFn: () => getClients(realm),
    enabled: confidential,
  });
  const candidates = (clients ?? [])
    .map((c) => c.clientId)
    .filter((id) => id !== client.clientId)
    .sort();
  // An audience whose client was deleted stays listed until it is unticked.
  const listed = [...candidates, ...audiences.filter((a) => !candidates.includes(a))];

  const mutation = useMutation({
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
      queryClient.invalidateQueries({ queryKey: ['client', realm, client.id] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  function toggleAudience(id: string, on: boolean) {
    setAudiences((list) =>
      on ? [...list.filter((a) => a !== id), id] : list.filter((a) => a !== id),
    );
  }

  const serverMessage = (() => {
    const err = mutation.error as {
      response?: { data?: { message?: string | string[] } };
    } | null;
    const message = err?.response?.data?.message;
    return Array.isArray(message) ? message.join('; ') : message;
  })();

  return (
    <form
      onSubmit={handleSubmit}
      aria-labelledby="token-exchange-heading"
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div>
        <h2 id="token-exchange-heading" className="text-lg font-semibold text-fg">
          Token Exchange
        </h2>
        <p className="mt-1 text-sm text-subtle">
          Let this client exchange a user&apos;s access token it received for a token to another client of the realm
          (RFC 8693), with the same or fewer scopes and roles. No refresh token is issued for an exchanged token.
        </p>
      </div>

      {!confidential ? (
        <p className="text-sm text-muted">Only a confidential client can exchange tokens.</p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="token-exchange-enabled"
              checked={enabled}
              disabled={!canWrite}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="token-exchange-enabled" className="text-sm font-medium text-muted">
              Allow token exchange
            </label>
          </div>

          {enabled && (
            <fieldset>
              <legend className="mb-1.5 block text-sm font-medium text-muted">
                Audiences this client may exchange tokens for
              </legend>
              {listed.length === 0 ? (
                <p className="text-sm text-subtle">The realm has no other clients.</p>
              ) : (
                <div className="max-h-60 space-y-2 overflow-y-auto">
                  {listed.map((id) => (
                    <div key={id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id={`token-exchange-audience-${id}`}
                        checked={audiences.includes(id)}
                        disabled={!canWrite}
                        onChange={(e) => toggleAudience(id, e.target.checked)}
                        className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                      />
                      <label htmlFor={`token-exchange-audience-${id}`} className="font-mono text-sm text-muted">
                        {id}
                      </label>
                    </div>
                  ))}
                </div>
              )}
              {audiences.length === 0 && (
                <p className="mt-2 text-xs text-subtle">
                  With no audience selected the client cannot exchange any token.
                </p>
              )}
            </fieldset>
          )}

          {mutation.isSuccess && (
            <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">Token exchange settings saved.</div>
          )}
          {mutation.isError && (
            <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {serverMessage ?? 'Failed to save the token exchange settings.'}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canWrite || mutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {mutation.isPending ? 'Saving...' : 'Save token exchange'}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
