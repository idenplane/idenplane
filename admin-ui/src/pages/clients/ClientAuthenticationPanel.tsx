import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { updateClient } from '../../api/clients';
import type { Client, TokenEndpointAuthMethod } from '../../types';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/** The methods this panel sets; the certificate methods are set through the API. */
const SELECTABLE: Array<{
  value: '' | TokenEndpointAuthMethod;
  label: string;
}> = [
  { value: '', label: 'Client secret (Basic or POST)' },
  { value: 'client_secret_basic', label: 'Client secret, HTTP Basic only' },
  { value: 'client_secret_post', label: 'Client secret, POST body only' },
  {
    value: 'private_key_jwt',
    label: 'Signed JWT with a private key (private_key_jwt)',
  },
];

type KeySource = 'jwksUri' | 'jwks';

/** Why the inline JWK Set text cannot be sent, or null. */
function jwksTextProblem(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'Not valid JSON.';
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { keys?: unknown }).keys)
  ) {
    return 'A JWK Set is an object with a "keys" array.';
  }
  return null;
}

/**
 * How a confidential client authenticates at the token, introspection and
 * revocation endpoints: with its secret, or with a JWT signed by a key it
 * holds (private_key_jwt), whose public keys are registered here as a JWKS
 * URL or an inline JWK Set. The server validates the keys.
 */
export default function ClientAuthenticationPanel({
  realm,
  client,
  canWrite,
}: {
  realm: string;
  client: Client;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const current = client.tokenEndpointAuthMethod ?? '';
  const certificateMethod =
    current === 'tls_client_auth' || current === 'self_signed_tls_client_auth';
  const [method, setMethod] = useState<'' | TokenEndpointAuthMethod>(current);
  const [source, setSource] = useState<KeySource>(
    client.jwks ? 'jwks' : 'jwksUri',
  );
  const [jwksUri, setJwksUri] = useState(client.jwksUri ?? '');
  const [jwksText, setJwksText] = useState(
    client.jwks ? JSON.stringify(client.jwks, null, 2) : '',
  );

  const usesKeys = method === 'private_key_jwt';
  const localProblem = !usesKeys
    ? null
    : source === 'jwksUri'
      ? jwksUri.trim() === ''
        ? 'Enter the URL the client publishes its JWK Set at.'
        : null
      : jwksTextProblem(jwksText);

  const mutation = useMutation({
    mutationFn: () =>
      updateClient(realm, client.id, {
        tokenEndpointAuthMethod: method === '' ? null : method,
        jwksUri: usesKeys && source === 'jwksUri' ? jwksUri.trim() : null,
        jwks:
          usesKeys && source === 'jwks'
            ? (JSON.parse(jwksText) as Record<string, unknown>)
            : null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client', realm, client.id] });
    },
  });

  if (certificateMethod) {
    return (
      <div className="space-y-2 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">Client Authentication</h2>
        <p className="text-sm text-muted">
          This client authenticates with a TLS client certificate (
          <code>{current}</code>). Change it through the admin API.
        </p>
      </div>
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (localProblem) return;
    mutation.mutate();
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
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
      aria-label="Client authentication"
    >
      <h2 className="text-lg font-semibold text-fg">Client Authentication</h2>
      <div>
        <label
          htmlFor="field-client-tokenEndpointAuthMethod"
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          Authentication method
        </label>
        <select
          id="field-client-tokenEndpointAuthMethod"
          value={method}
          disabled={!canWrite}
          onChange={(e) =>
            setMethod(e.target.value as '' | TokenEndpointAuthMethod)
          }
          className={inputClass}
        >
          {SELECTABLE.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-subtle">
          Used at the token, introspection, revocation and device authorization
          endpoints.
        </p>
      </div>

      {usesKeys && (
        <fieldset className="space-y-3">
          <legend className="mb-1.5 text-sm font-medium text-muted">
            Public keys
          </legend>
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="jwk-source"
                checked={source === 'jwksUri'}
                disabled={!canWrite}
                onChange={() => setSource('jwksUri')}
              />
              Fetch from a URL
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="jwk-source"
                checked={source === 'jwks'}
                disabled={!canWrite}
                onChange={() => setSource('jwks')}
              />
              Paste the keys
            </label>
          </div>
          {source === 'jwksUri' ? (
            <div>
              <label
                htmlFor="field-client-jwksUri"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                JWKS URL
              </label>
              <input
                id="field-client-jwksUri"
                type="url"
                value={jwksUri}
                disabled={!canWrite}
                onChange={(e) => setJwksUri(e.target.value)}
                placeholder="https://app.example.com/.well-known/jwks.json"
                className={inputClass}
              />
              <p className="mt-1 text-xs text-subtle">
                Fetched when needed and cached for 5 minutes; an unknown key ID
                fetches it again, so the client can rotate keys by publishing
                the new one first.
              </p>
            </div>
          ) : (
            <div>
              <label
                htmlFor="field-client-jwks"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                JWK Set (public keys only)
              </label>
              <textarea
                id="field-client-jwks"
                value={jwksText}
                disabled={!canWrite}
                onChange={(e) => setJwksText(e.target.value)}
                rows={6}
                placeholder='{"keys":[{"kty":"EC","crv":"P-256","x":"…","y":"…","kid":"key-1"}]}'
                className={`${inputClass} font-mono`}
              />
              <p className="mt-1 text-xs text-subtle">
                RSA (2048 bits or more) or P-256 keys. Assertions are signed
                with RS256, PS256 or ES256.
              </p>
            </div>
          )}
        </fieldset>
      )}

      {localProblem && (
        <p
          role="alert"
          className="text-sm text-danger-fg"
          data-testid="client-auth-problem"
        >
          {localProblem}
        </p>
      )}
      {mutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          Client authentication updated.
        </div>
      )}
      {mutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {serverMessage ?? 'Failed to update client authentication.'}
        </div>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canWrite || mutation.isPending || localProblem !== null}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {mutation.isPending ? 'Saving...' : 'Save Authentication'}
        </button>
      </div>
    </form>
  );
}
