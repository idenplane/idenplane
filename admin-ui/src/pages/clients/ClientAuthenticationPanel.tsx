import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { updateClient } from '../../api/clients';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Alert, Button, Input, Ltr } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import type { Client, TokenEndpointAuthMethod } from '../../types';
import { useT, type TranslationKey } from '../../i18n';
import CertificateSection from '../mtls/CertificateSection';
import { ConfirmationReason } from '../mtls/ConfirmationReason';
import { useFormFailure } from '../mtls/useFormFailure';

const inputClass =
  'w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

const SELECTABLE: Array<{
  value: '' | TokenEndpointAuthMethod;
  label: TranslationKey<'clients'>;
}> = [
  { value: '', label: 'auth.methods.secret' },
  { value: 'client_secret_basic', label: 'auth.methods.secretBasic' },
  { value: 'client_secret_post', label: 'auth.methods.secretPost' },
  { value: 'private_key_jwt', label: 'auth.methods.privateKeyJwt' },
  { value: 'tls_client_auth', label: 'auth.methods.ca' },
  { value: 'self_signed_tls_client_auth', label: 'auth.methods.pinned' },
];

const RULES = [
  'tlsClientAuthSubjectDn',
  'tlsClientAuthSanDns',
  'tlsClientAuthSanUri',
  'tlsClientAuthSanIp',
  'tlsClientAuthSanEmail',
] as const;
type Rule = (typeof RULES)[number];
type AuthenticationClient = Client &
  Partial<Record<Rule, string | null>> & {
    tlsClientCertificateBoundAccessTokens?: boolean;
  };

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

export default function ClientAuthenticationPanel({
  realm,
  client,
  canWrite,
}: {
  realm: string;
  client: AuthenticationClient;
  canWrite: boolean;
}) {
  const { t, rich } = useT('clients');
  const queryClient = useQueryClient();
  const notify = useNotify();
  const current = client.tokenEndpointAuthMethod ?? '';
  const canChangeMethod = client.clientType === 'CONFIDENTIAL';
  const currentRule = RULES.find((field) => client[field]);
  const [rule, setRule] = useState<Rule>(currentRule ?? RULES[0]);
  const [ruleValue, setRuleValue] = useState(client[rule] ?? '');
  const bound = client.tlsClientCertificateBoundAccessTokens ?? false;
  const [bindTokens, setBindTokens] = useState(bound);
  const [confirm, setConfirm] = useState(false);
  const [showCertificates, setShowCertificates] = useState(false);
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

  const requiresKeys = method === 'private_key_jwt';
  const usesKeys = requiresKeys || registerKeys;
  const ca = method === 'tls_client_auth';
  const pinned = method === 'self_signed_tls_client_auth';
  const needsRule = ca && !ruleValue.trim();
  const changesTls =
    bound !== bindTokens ||
    (method !== current &&
      (ca || pinned || current.endsWith('tls_client_auth'))) ||
    (ca && (currentRule !== rule || client[rule] !== ruleValue.trim()));
  const localProblem = !usesKeys
    ? null
    : source === 'jwksUri'
      ? jwksUri.trim() === ''
        ? 'auth.problems.jwksUriRequired'
        : null
      : jwksTextProblem(jwksText);

  const mutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () =>
      updateClient(realm, client.id, {
        ...(canChangeMethod ? { tokenEndpointAuthMethod: method || null } : {}),
        ...(currentRule && (!ca || currentRule !== rule)
          ? { [currentRule]: null }
          : {}),
        ...(ca ? { [rule]: ruleValue.trim() } : {}),
        ...(bound !== bindTokens
          ? { tlsClientCertificateBoundAccessTokens: bindTokens }
          : {}),
        jwksUri: usesKeys && source === 'jwksUri' ? jwksUri.trim() : null,
        jwks:
          usesKeys && source === 'jwks'
            ? (JSON.parse(jwksText) as Record<string, unknown>)
            : null,
      }),
    onSuccess: () => {
      notify('success', ['clients', 'auth.saved']);
      queryClient.invalidateQueries({ queryKey: ['client', realm, client.id] });
      queryClient.invalidateQueries({ queryKey: ['clients', realm] });
    },
  });
  const { formRef, failure, errors } = useFormFailure(mutation.error, confirm);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || localProblem || needsRule || confirm) return;
    if (changesTls) {
      mutation.reset();
      setConfirm(true);
    } else mutation.mutate();
  }

  return (
    <>
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        onChange={() => {
          if (mutation.isError) mutation.reset();
        }}
        className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
        aria-label={t('auth.formLabel')}
      >
        <h2 className="text-lg font-semibold text-fg">{t('auth.title')}</h2>
        <fieldset
          className="space-y-4"
          disabled={!canWrite || mutation.isPending || confirm}
        >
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
                aria-invalid={!!errors.tokenEndpointAuthMethod}
                aria-describedby={
                  errors.tokenEndpointAuthMethod
                    ? 'client-method-error'
                    : undefined
                }
                onChange={(e) => {
                  const next = e.target.value as '' | TokenEndpointAuthMethod;
                  if (
                    method === 'private_key_jwt' &&
                    next.endsWith('tls_client_auth') &&
                    (jwksUri || jwksText)
                  ) {
                    setRegisterKeys(true);
                  }
                  setMethod(next);
                }}
                className={inputClass}
              >
                {SELECTABLE.map((m) => (
                  <option key={m.value} value={m.value}>
                    {t(m.label)}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-subtle">{t('auth.methodHint')}</p>
              {errors.tokenEndpointAuthMethod && (
                <p id="client-method-error" className="text-sm text-danger-fg">
                  {errors.tokenEndpointAuthMethod.join(' ')}
                </p>
              )}
            </div>
          )}
          {ca && (
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <label className="text-sm font-medium text-muted">
                {t('auth.rule')}
                <select
                  className={`${inputClass} mt-1`}
                  value={rule}
                  onChange={(event) => {
                    const field = event.target.value as Rule;
                    setRule(field);
                    setRuleValue(client[field] ?? '');
                  }}
                >
                  {RULES.map((field) => (
                    <option key={field} value={field}>
                      {t(`auth.${field}`)}
                    </option>
                  ))}
                </select>
              </label>
              <Input
                name={rule}
                label={t('auth.ruleValue')}
                dir="ltr"
                required
                value={ruleValue}
                onChange={(event) => setRuleValue(event.target.value)}
                error={
                  needsRule ? t('auth.ruleRequired') : errors[rule]?.join(' ')
                }
              />
            </div>
          )}
          {(ca || pinned) && (
            <p className="text-sm text-muted">
              {t(ca ? 'auth.caHint' : 'auth.pinnedHint')}
            </p>
          )}
          <div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={bindTokens}
                onChange={(event) => setBindTokens(event.target.checked)}
                aria-invalid={!!errors.tlsClientCertificateBoundAccessTokens}
                aria-describedby="client-binding-hint"
              />
              {t('auth.bind')}
            </label>
            <p id="client-binding-hint" className="mt-1 text-xs text-subtle">
              {errors.tlsClientCertificateBoundAccessTokens?.join(' ') ??
                t('auth.bindHint')}
            </p>
          </div>
          {!requiresKeys && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={registerKeys}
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
                    onChange={() => setSource('jwksUri')}
                  />
                  {t('auth.source.uri')}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="jwk-source"
                    checked={source === 'jwks'}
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
                    aria-invalid={!!errors.jwksUri || !!localProblem}
                    aria-describedby={
                      localProblem
                        ? 'client-auth-problem'
                        : 'client-jwks-uri-hint'
                    }
                    onChange={(e) => setJwksUri(e.target.value)}
                    placeholder="https://app.example.com/.well-known/jwks.json"
                    className={inputClass}
                  />
                  <p
                    id="client-jwks-uri-hint"
                    className="mt-1 text-xs text-subtle"
                  >
                    {errors.jwksUri?.join(' ') ?? t('auth.jwksUriHint')}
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
                    aria-invalid={!!errors.jwks || !!localProblem}
                    aria-describedby={
                      localProblem ? 'client-auth-problem' : 'client-jwks-hint'
                    }
                    onChange={(e) => setJwksText(e.target.value)}
                    rows={6}
                    dir="ltr"
                    placeholder='{"keys":[{"kty":"EC","crv":"P-256","x":"…","y":"…","kid":"key-1"}]}'
                    className={`${inputClass} font-mono`}
                  />
                  <p id="client-jwks-hint" className="mt-1 text-xs text-subtle">
                    {errors.jwks?.join(' ') ?? t('auth.jwksHint')}
                  </p>
                </div>
              )}
            </fieldset>
          )}

          {localProblem && (
            <p
              role="alert"
              id="client-auth-problem"
              className="text-sm text-danger-fg"
              data-testid="client-auth-problem"
            >
              {t(localProblem)}
            </p>
          )}
        </fieldset>
        {failure && !confirm && (
          <Alert title={t('auth.saveFailed')}>{failure.message}</Alert>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <Link
            to={`/console/realms/${encodeURIComponent(realm)}/mtls`}
            className="text-sm font-medium text-accent hover:underline"
          >
            {t('auth.realm')}
          </Link>
          <Button
            type="submit"
            loading={mutation.isPending}
            disabled={
              !canWrite || confirm || needsRule || localProblem !== null
            }
          >
            {t('auth.save')}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={canWrite && confirm}
        title={t('auth.confirm')}
        message={
          <>
            {rich('auth.warning', { client: <Ltr>{client.clientId}</Ltr> })}
            <ConfirmationReason error={mutation.error} />
          </>
        }
        confirmText={t('auth.save')}
        onConfirm={() => mutation.mutateAsync()}
        onClose={() => setConfirm(false)}
      />
      {canChangeMethod &&
        (pinned ||
        current === 'self_signed_tls_client_auth' ||
        showCertificates ? (
          <CertificateSection
            scope={{
              kind: 'client',
              realm,
              clientId: client.id,
              clientName: client.clientId,
            }}
            canWrite={canWrite}
          />
        ) : (
          <Button variant="secondary" onClick={() => setShowCertificates(true)}>
            {t('auth.manage')}
          </Button>
        ))}
    </>
  );
}
