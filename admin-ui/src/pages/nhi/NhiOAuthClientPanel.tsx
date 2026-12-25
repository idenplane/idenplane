import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createNhiOAuthClient,
  deleteNhiOAuthClient,
  getNhiOAuthClient,
  type NhiClientAuthMethod,
} from '../../api/nhi';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Button, Ltr, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFailure } from './useFormFailure';
import { useT, type TranslationKey } from '../../i18n';

const METHOD_LABEL_KEYS: Record<NhiClientAuthMethod, TranslationKey<'nhi'>> = {
  self_signed_tls_client_auth: 'oauthClient.method.selfSigned',
  tls_client_auth: 'oauthClient.method.caIssued',
  client_secret_basic: 'oauthClient.method.secretBasic',
  client_secret_post: 'oauthClient.method.secretPost',
};

/** The client authenticates with an OAUTH credential's secret, not a certificate. */
function isSecretMethod(method: NhiClientAuthMethod): boolean {
  return method === 'client_secret_basic' || method === 'client_secret_post';
}

interface Props {
  realmName: string;
  identityId: string;
  /** A decommissioned identity cannot get a client. */
  readOnly?: boolean;
}

/**
 * The identity's OAuth client: the device asks the realm's token endpoint for
 * client_credentials tokens with its own certificate (RFC 8705, tokens bound
 * to the certificate) or with the secret of one of its OAUTH credentials.
 */
export default function NhiOAuthClientPanel({
  realmName,
  identityId,
  readOnly,
}: Props) {
  const { t, rich } = useT('nhi');
  const queryClient = useQueryClient();
  const queryKey = ['nhi-oauth-client', realmName, identityId];
  const [method, setMethod] = useState<'' | NhiClientAuthMethod>('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const notify = useNotify();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey,
    queryFn: () => getNhiOAuthClient(realmName, identityId),
  });

  const client = query.data;
  const createMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      createNhiOAuthClient(
        realmName,
        identityId,
        method ? { tokenEndpointAuthMethod: method } : {},
      ),
    onSuccess: (created) => {
      queryClient.setQueryData(queryKey, created);
      notify('success', ['nhi', 'oauthClient.created']);
    },
  });

  const failure = useFormFailure(
    createMutation.error,
    t('oauthClient.createFailed'),
  );
  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteNhiOAuthClient(realmName, identityId),
    onSuccess: () => {
      queryClient.setQueryData(queryKey, null);
      notify('success', ['nhi', 'oauthClient.deleted']);
    },
  });

  const methodLabel = (value: NhiClientAuthMethod) =>
    rich(METHOD_LABEL_KEYS[value], { method: <Ltr>{value}</Ltr> });

  return (
    <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div>
        <h2 className="text-lg font-semibold text-fg">
          {t('oauthClient.title')}
        </h2>
        <p className="mt-1 text-sm text-subtle">
          {rich('oauthClient.description', {
            grant: <Ltr>client_credentials</Ltr>,
          })}
        </p>
      </div>

      <QueryState
        query={query}
        loading={t('oauthClient.loading')}
        failed={t('oauthClient.loadFailed')}
      >
        {client ? (
          <>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-subtle">{t('oauthClient.clientId')}</dt>
                <dd className="mt-0.5 font-mono text-fg break-all">
                  <Ltr>{client.clientId}</Ltr>
                </dd>
              </div>
              <div>
                <dt className="text-subtle">
                  {t('oauthClient.authentication')}
                </dt>
                <dd className="mt-0.5 text-fg">
                  {methodLabel(client.tokenEndpointAuthMethod)}
                </dd>
              </div>
              <div>
                <dt className="text-subtle">
                  {t('oauthClient.tokenEndpoint')}
                </dt>
                <dd className="mt-0.5 font-mono text-fg break-all">
                  <Ltr>{client.tokenEndpoint}</Ltr>
                </dd>
              </div>
              <div>
                <dt className="text-subtle">{t('oauthClient.tokens')}</dt>
                <dd className="mt-0.5 text-fg">
                  {client.tlsClientCertificateBoundAccessTokens
                    ? t('oauthClient.boundAlways')
                    : t('oauthClient.notBound')}
                </dd>
              </div>
            </dl>
            {!client.mtlsClientAuthEnabled &&
              !isSecretMethod(client.tokenEndpointAuthMethod) && (
                <div
                  role="status"
                  className="rounded-md bg-warning-soft p-3 text-sm text-warning-fg"
                >
                  {t('oauthClient.mtlsOff')}
                </div>
              )}
            {!readOnly && (
              <Button
                variant="danger"
                loading={deleteMutation.isPending}
                onClick={() => setConfirmDelete(true)}
              >
                {t('oauthClient.delete')}
              </Button>
            )}
          </>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-subtle">{t('oauthClient.none')}</p>
            {!readOnly && (
              <form
                id={failure.id}
                onSubmit={(event) => {
                  event.preventDefault();
                  createMutation.mutate();
                }}
                className="flex flex-wrap items-end gap-3"
              >
                <div>
                  <label
                    htmlFor="field-nhi-client-method"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('oauthClient.authentication')}
                  </label>
                  <select
                    id="field-nhi-client-method"
                    disabled={createMutation.isPending}
                    {...failure.field('tokenEndpointAuthMethod')}
                    value={method}
                    onChange={(e) =>
                      setMethod(e.target.value as '' | NhiClientAuthMethod)
                    }
                    className="rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="">{t('oauthClient.fromCredentials')}</option>
                    {(
                      Object.keys(METHOD_LABEL_KEYS) as NhiClientAuthMethod[]
                    ).map((value) => (
                      <option key={value} value={value}>
                        {t(METHOD_LABEL_KEYS[value], { method: value })}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  type="submit"
                  loading={createMutation.isPending}
                  loadingLabel={t('oauthClient.creating')}
                >
                  {t('oauthClient.create')}
                </Button>
                {failure.alert}
              </form>
            )}
          </div>
        )}

        <ConfirmDialog
          isOpen={confirmDelete && !!client && !readOnly}
          title={t('oauthClient.delete')}
          message={t('oauthClient.deleteMessage')}
          onConfirm={() => deleteMutation.mutateAsync()}
          onClose={() => setConfirmDelete(false)}
        />
      </QueryState>
    </div>
  );
}
