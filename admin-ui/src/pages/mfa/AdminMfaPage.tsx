import ConnectedApps from '../../components/ConnectedApps';
import { usePermissions } from '../../hooks/usePermissions';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { consoleReturnPath } from '../../auth/returnTo';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateTotp,
  getMfaStatus,
  passkeyRegistrationOptions,
  regenerateRecoveryCodes,
  registerPasskey,
  removePasskey,
  removeTotp,
  startTotp,
} from '../../api/adminMfa';
import { useAuth } from '../../hooks/useAuth';
import apiClient, { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useNotify } from '../../hooks/useNotify';
import {
  EmptyState,
  QueryState,
  Alert,
  Badge,
  Button,
  Card,
  Icons,
  Input,
} from '../../components/ui';
import StepUpConfirmDialog from './StepUpConfirmDialog';
import { withStepUp } from '../../utils/stepUp';
import { createPasskey, passkeysSupported } from '../../utils/webauthn';
import RecoveryCodesPanel from './RecoveryCodesPanel';
import { useFormat, useT } from '../../i18n';

const STATUS_KEY = ['admin-mfa-status'];

/** The base32 secret in groups of four, for typing it in by hand. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

function TotpEnrolment({
  onActivated,
}: {
  onActivated: (codes: string[] | null, token?: string) => void;
}) {
  const { t } = useT('mfa');
  const codeRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const begin = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => withStepUp(startTotp),
  });
  const setup = begin.data;
  const activate = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => activateTotp(code.trim()),
    onSuccess: (data) => {
      onActivated(data.recoveryCodes, data.access_token);
      begin.reset();
      setCode('');
      activate.reset();
    },
  });
  const failure =
    activate.error && !isAuthInterruption(activate.error)
      ? normalizeApiError(activate.error)
      : null;
  useEffect(() => {
    if (activate.error && !isAuthInterruption(activate.error))
      codeRef.current?.focus();
  }, [activate.error]);

  if (!setup) {
    return (
      <div>
        {begin.isError && !isAuthInterruption(begin.error) && (
          <Alert className="mb-3">
            {normalizeApiError(begin.error).message}
          </Alert>
        )}
        <Button
          icon={Icons.Plus}
          onClick={() => begin.mutate()}
          loading={begin.isPending}
        >
          {t('totp.setUp')}
        </Button>
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    activate.mutate();
  };

  return (
    <div className="grid gap-5 md:grid-cols-[180px_1fr]">
      <img
        src={setup.qrCodeDataUrl}
        alt={t('totp.qrAlt')}
        className="h-[180px] w-[180px] rounded-lg border border-line bg-white p-2"
      />
      <form onSubmit={submit} className="flex flex-col gap-3">
        <p role="status" className="text-sm text-muted">
          {t('totp.scan')}
        </p>
        <code
          className="w-fit select-all rounded-md border border-line bg-sunken px-3 py-1.5 font-mono text-[13px] tracking-wide text-fg"
          data-testid="totp-secret"
        >
          {grouped(setup.secret)}
        </code>
        <Input
          ref={codeRef}
          disabled={activate.isPending}
          error={failure?.fieldErrors.code?.join(' ')}
          aria-invalid={!!failure}
          aria-describedby={failure ? 'totp-error' : undefined}
          label={t('totp.code')}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123456"
          maxLength={8}
          required
        />
        {failure && <Alert id="totp-error">{failure.message}</Alert>}
        <div className="flex gap-2">
          <Button
            type="submit"
            loading={activate.isPending}
            loadingLabel={t('totp.checking')}
            disabled={!code.trim()}
          >
            {t('totp.activate')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={activate.isPending}
            onClick={() => {
              begin.reset();
              activate.reset();
              setCode('');
            }}
          >
            {t('common:actions.cancel')}
          </Button>
        </div>
      </form>
    </div>
  );
}

function AddPasskey({
  onAdded,
}: {
  onAdded: (codes: string[] | null, token?: string) => void;
}) {
  const { t } = useT('mfa');
  const [name, setName] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const add = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: async () => {
      const options = await withStepUp(passkeyRegistrationOptions);
      const response = await createPasskey(options);
      return registerPasskey(response, name.trim());
    },
    onSuccess: (data) => {
      setName('');
      onAdded(data.recoveryCodes, data.access_token);
      add.reset();
    },
  });

  const failure =
    add.error && !isAuthInterruption(add.error)
      ? normalizeApiError(add.error)
      : null;
  useEffect(() => {
    if (add.error && normalizeApiError(add.error).fieldErrors.name)
      nameRef.current?.focus();
  }, [add.error]);

  if (!passkeysSupported()) {
    return <p className="text-sm text-subtle">{t('passkeys.unsupported')}</p>;
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <div className="sm:w-72">
        <Input
          ref={nameRef}
          disabled={add.isPending}
          error={failure?.fieldErrors.name?.join(' ')}
          label={t('passkeys.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('passkeys.namePlaceholder')}
          maxLength={64}
        />
      </div>
      <Button
        icon={Icons.Plus}
        onClick={() => add.mutate()}
        loading={add.isPending}
        loadingLabel={t('passkeys.waiting')}
      >
        {t('passkeys.add')}
      </Button>
      {failure && (
        <Alert>
          {failure.kind === 'unknown'
            ? t('passkeys.notRegistered')
            : failure.message}
        </Alert>
      )}
    </div>
  );
}

/**
 * The signed-in admin's second factors for the console: an authenticator
 * app (TOTP), passkeys, and recovery codes. Shown on its own, outside the
 * console layout, so an admin who must enrol first can reach it.
 */
export default function AdminMfaPage() {
  const { t, rich } = useT('mfa');
  const format = useFormat();
  const formatDate = (value: string | null) =>
    value ? format.date(value) : t('never');
  const queryClient = useQueryClient();
  const { keepToken, clearAuthState } = useAuth();
  const navigate = useNavigate();
  const notify = useNotify();
  const logout = useActionMutation({
    networkMode: 'always',
    feedback: 'local',
    gcTime: 0,
    mutationFn: async () => {
      await apiClient.post('/auth/logout');
    },
    onSuccess: () => notify('success', ['mfa', 'signedOut']),
    onError: (error) => {
      if (!isAuthInterruption(error))
        notify('warning', ['mfa', 'localSignOut']);
    },
    onSettled: () => {
      clearAuthState();
      navigate('/console/login');
    },
  });
  const me = usePermissions();
  const { search } = useLocation();
  const destination = consoleReturnPath(
    new URLSearchParams(search).get('returnTo'),
  );
  const [codes, setCodes] = useState<string[] | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [confirm, setConfirm] = useState<
    { kind: 'totp' } | { kind: 'passkey'; id: string; name: string } | null
  >(null);
  const status = useQuery({
    meta: { feedback: 'local' },
    queryKey: STATUS_KEY,
    queryFn: getMfaStatus,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: STATUS_KEY });
  const enrolled = (newCodes: string[] | null, token?: string) => {
    if (token) keepToken(token);
    if (newCodes?.length) setCodes(newCodes);
    else notify('success', ['mfa', 'factorAdded']);
    void refresh();
  };

  const remove = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (target: NonNullable<typeof confirm>) =>
      withStepUp(() =>
        target.kind === 'totp' ? removeTotp() : removePasskey(target.id),
      ),
    onSuccess: () => {
      setCodes(null);
      notify('success', ['mfa', 'factorRemoved']);
      void refresh();
    },
  });
  const regenerate = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => withStepUp(regenerateRecoveryCodes),
    onSuccess: (newCodes) => {
      setCodes(newCodes);
      regenerate.reset();
      void refresh();
    },
  });

  const data = status.data;
  const mustEnrol = !!data && data.policy.required && !data.enrolled;

  return (
    <div className="min-h-screen bg-canvas">
      <header className="flex items-center justify-between border-b border-line bg-surface px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <Icons.IpMark size={28} fg="var(--fg)" accent="#10b981" />
          <span className="text-[15px] font-semibold text-fg" translate="no">
            idenplane
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!mustEnrol && (
            <Link
              to={destination}
              className="text-sm font-medium text-accent hover:text-accent-hover"
            >
              {t('backToConsole')}
            </Link>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={Icons.Logout}
            onClick={() => logout.mutate()}
            loading={logout.isPending}
          >
            {t('signOut')}
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <div>
          <h1 className="text-xl font-semibold text-fg">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted">{t('intro')}</p>
        </div>

        <QueryState
          query={status}
          loading={t('common:status.loading')}
          failed={t('loadFailed')}
        >
          {mustEnrol && (
            <Alert variant="warning" title={t('mustEnrol.title')}>
              {t('mustEnrol.body')}
            </Alert>
          )}

          {codes && (
            <RecoveryCodesPanel codes={codes} onDone={() => setCodes(null)} />
          )}

          {data && !codes && data.enrolled && data.policy.required && (
            <Alert variant="success" title={t('setUp.title')}>
              {rich('setUp.body', {
                link: (chunks) => (
                  <Link to="/console" className="font-medium underline">
                    {chunks}
                  </Link>
                ),
              })}
            </Alert>
          )}

          {data && (
            <>
              <Card>
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-fg">
                      {t('totp.title')}
                    </h2>
                    <p className="text-sm text-muted">{t('totp.hint')}</p>
                  </div>
                  {data.totp && <Badge variant="success">{t('totp.on')}</Badge>}
                </div>
                {data.totp ? (
                  <Button
                    size="sm"
                    variant="danger"
                    icon={Icons.Trash}
                    onClick={() => setConfirm({ kind: 'totp' })}
                  >
                    {t('totp.remove')}
                  </Button>
                ) : (
                  <TotpEnrolment onActivated={enrolled} />
                )}
              </Card>

              <Card>
                <div className="mb-4">
                  <h2 className="text-base font-semibold text-fg">
                    {t('passkeys.title')}
                  </h2>
                  <p className="text-sm text-muted">{t('passkeys.hint')}</p>
                </div>
                {data.passkeys.length === 0 ? (
                  <EmptyState title={t('passkeys.empty')} />
                ) : (
                  <ul className="mb-4 divide-y divide-line rounded-lg border border-line">
                    {data.passkeys.map((p) => (
                      <li
                        key={p.id}
                        className="flex items-center justify-between gap-3 px-3 py-2"
                      >
                        <div>
                          <div className="text-sm font-medium text-fg">
                            {p.name ?? t('passkeys.defaultName')}
                          </div>
                          <div className="text-xs text-subtle">
                            {t('passkeys.dates', {
                              added: formatDate(p.createdAt),
                              lastUsed: formatDate(p.lastUsedAt),
                            })}
                          </div>
                        </div>
                        <Button
                          size="xs"
                          variant="danger"
                          aria-label={
                            p.name
                              ? t('passkeys.removeLabelNamed', { name: p.name })
                              : t('passkeys.removeLabel')
                          }
                          onClick={() =>
                            setConfirm({
                              kind: 'passkey',
                              id: p.id,
                              name: p.name ?? t('passkeys.thisPasskey'),
                            })
                          }
                        >
                          {t('common:actions.remove')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <AddPasskey onAdded={enrolled} />
              </Card>

              {data.enrolled && (
                <Card>
                  <h2 className="text-base font-semibold text-fg">
                    {t('recovery.title')}
                  </h2>
                  <p className="mt-1 text-sm text-muted">
                    {t('recovery.remaining', {
                      count: data.recoveryCodes.remaining,
                    })}
                  </p>
                  {data.recoveryCodes.oldFormat && (
                    <Alert
                      variant="warning"
                      className="mt-3"
                      title={t('recovery.oldTitle')}
                    >
                      {t('recovery.oldBody')}
                    </Alert>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    className="mt-3"
                    onClick={() => setRegenerating(true)}
                    disabled={regenerate.isPending}
                  >
                    {t('recovery.generate')}
                  </Button>
                </Card>
              )}

              {me.mcpRemoteEnabled && !mustEnrol && !me.isApiKey && (
                <ConnectedApps username={me.username} />
              )}
            </>
          )}
          <StepUpConfirmDialog
            open={regenerating}
            title={t('recovery.generate')}
            message={t('recovery.confirm')}
            confirmText={t('recovery.generate')}
            onConfirm={() => regenerate.mutateAsync()}
            onClose={() => setRegenerating(false)}
          />
          {confirm && (
            <StepUpConfirmDialog
              open
              title={
                confirm.kind === 'totp'
                  ? t('confirm.totpTitle')
                  : t('confirm.passkeyTitle')
              }
              message={
                confirm.kind === 'passkey'
                  ? t('confirm.passkeyMessage', { name: confirm.name })
                  : t('confirm.totpMessage')
              }
              confirmText={t('common:actions.remove')}
              onConfirm={() => remove.mutateAsync(confirm)}
              onClose={() => setConfirm(null)}
            />
          )}
        </QueryState>
      </main>
    </div>
  );
}
