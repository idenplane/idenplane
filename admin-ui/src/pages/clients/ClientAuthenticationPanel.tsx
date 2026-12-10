import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { updateClient } from '../../api/clients';
import type { Client, TokenEndpointAuthMethod } from '../../types';
import { useT, type TranslationKey } from '../../i18n';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

/** The methods this panel sets; the certificate methods are set through the API. */
const SELECTABLE: Array<{
  value: '' | TokenEndpointAuthMethod;
  label: TranslationKey<'clients'>;
}> = [
  { value: '', label: 'auth.methods.secret' },
  { value: 'client_secret_basic', label: 'auth.methods.secretBasic' },
  { value: 'client_secret_post', label: 'auth.methods.secretPost' },
  { value: 'private_key_jwt', label: 'auth.methods.privateKeyJwt' },
];

type KeySource = 'jwksUri' | 'jwks';

/** Why the inline JWK Set text cannot be sent (a translation key), or null. */
function jwksTextProblem(text: string): TranslationKey<'clients'> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'auth.problems.invalidJson';
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { keys?: unknown }).keys)
  ) {
    return 'auth.problems.notJwkSet';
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
  const { t, rich } = useT('clients');
  const queryClient = useQueryClient();
  const current = client.tokenEndpointAuthMethod ?? '';
  const certificateMethod =
    current === 'tls_client_auth' || current === 'self_signed_tls_client_auth';
  const canChangeMethod =
    client.clientType === 'CONFIDENTIAL' && !certificateMethod;
  const [registerKeys, setRegisterKeys] = useState(
    current !== 'private_key_jwt' && Boolean(client.jwks || client.jwksUri),
  );
  const [method, setMethod] = useState<'' | TokenEndpointAuthMethod>(current);
  const [source, setSource] = useState<KeySource>(
    client.jwks ? 'jwks' : 'jwksUri',
  );
  const [jwksUri, setJwksUri] = useState(client.jwksUri ?? '');
  const [jwksText, setJwksText] = useState(
    client.jwks ? JSON.stringify(client.jwks, null, 2) : '',
  );

  const requiresKeys =
    method === 'private_key_jwt' || client.requireSignedRequestObject;
  const usesKeys = requiresKeys || registerKeys;
  const localProblem = !usesKeys
    ? null
    : source === 'jwksUri'
      ? jwksUri.trim() === ''
        ? 'auth.problems.jwksUriRequired'
        : null
      : jwksTextProblem(jwksText);

  const mutation = useMutation({
    mutationFn: () =>
      updateClient(realm, client.id, {
        ...(canChangeMethod ? { tokenEndpointAuthMethod: method || null } : {}),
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
      aria-label={t('auth.formLabel')}
    >
      <h2 className="text-lg font-semibold text-fg">{t('auth.title')}</h2>
      {certificateMethod && (
        <p className="text-sm text-muted">
          {rich('auth.certificateMethod', { method: <code>{current}</code> })}
        </p>
      )}
      {canChangeMethod && (
        <div>
          <label
            htmlFor="field-client-tokenEndpointAuthMethod"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('auth.method')}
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
                {t(m.label)}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-subtle">{t('auth.methodHint')}</p>
        </div>
      )}
      {!requiresKeys && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={registerKeys}
            disabled={!canWrite}
            onChange={(e) => setRegisterKeys(e.target.checked)}
          />
          {t('auth.registerRequestObjectKeys')}
        </label>
      )}

      {usesKeys && (
        <fieldset className="space-y-3">
          <legend className="mb-1.5 text-sm font-medium text-muted">
            {t('auth.publicKeys')}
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
              {t('auth.source.uri')}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="jwk-source"
                checked={source === 'jwks'}
                disabled={!canWrite}
                onChange={() => setSource('jwks')}
              />
              {t('auth.source.inline')}
            </label>
          </div>
          {source === 'jwksUri' ? (
            <div>
              <label
                htmlFor="field-client-jwksUri"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('auth.jwksUri')}
              </label>
              <input
                id="field-client-jwksUri"
                type="url"
                dir="ltr"
                value={jwksUri}
                disabled={!canWrite}
                onChange={(e) => setJwksUri(e.target.value)}
                placeholder="https://app.example.com/.well-known/jwks.json"
                className={inputClass}
              />
              <p className="mt-1 text-xs text-subtle">
                {t('auth.jwksUriHint')}
              </p>
            </div>
          ) : (
            <div>
              <label
                htmlFor="field-client-jwks"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('auth.jwks')}
              </label>
              <textarea
                id="field-client-jwks"
                value={jwksText}
                disabled={!canWrite}
                onChange={(e) => setJwksText(e.target.value)}
                rows={6}
                dir="ltr"
                placeholder='{"keys":[{"kty":"EC","crv":"P-256","x":"…","y":"…","kid":"key-1"}]}'
                className={`${inputClass} font-mono`}
              />
              <p className="mt-1 text-xs text-subtle">{t('auth.jwksHint')}</p>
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
          {t(localProblem)}
        </p>
      )}
      {mutation.isSuccess && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('auth.saved')}
        </div>
      )}
      {mutation.isError && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {serverMessage ?? t('auth.saveFailed')}
        </div>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <button
          type="submit"
          disabled={!canWrite || mutation.isPending || localProblem !== null}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {mutation.isPending ? t('common:status.saving') : t('auth.save')}
        </button>
      </div>
    </form>
  );
}
