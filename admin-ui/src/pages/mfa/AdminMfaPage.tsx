import ConnectedApps from '../../components/ConnectedApps';
import { usePermissions } from '../../hooks/usePermissions';
import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { consoleReturnPath } from '../../auth/returnTo';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateTotp,
  getMfaStatus,
  passkeyRegistrationOptions,
  regenerateRecoveryCodes,
  registerPasskey,
  removePasskey,
  removeTotp,
  startTotp,
  type TotpSetup,
} from '../../api/adminMfa';
import { useAuth } from '../../hooks/useAuth';
import { Alert, Badge, Button, Card, Icons, Input } from '../../components/ui';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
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
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState('');
  const begin = useMutation({ mutationFn: () => withStepUp(startTotp), onSuccess: setSetup });
  const activate = useMutation({
    mutationFn: () => activateTotp(code.trim()),
    onSuccess: (data) => onActivated(data.recoveryCodes, data.access_token),
  });

  if (!setup) {
    return (
      <div>
        {begin.isError && (
          <Alert className="mb-3">{getErrorMessage(begin.error, t('totp.startFailed'))}</Alert>
        )}
        <Button icon={Icons.Plus} onClick={() => begin.mutate()} disabled={begin.isPending}>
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
        <p className="text-sm text-muted">
          {t('totp.scan')}
        </p>
        <code
          className="w-fit select-all rounded-md border border-line bg-sunken px-3 py-1.5 font-mono text-[13px] tracking-wide text-fg"
          data-testid="totp-secret"
        >
          {grouped(setup.secret)}
        </code>
        <Input
          label={t('totp.code')}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123456"
          maxLength={8}
          required
        />
        {activate.isError && (
          <Alert>{getErrorMessage(activate.error, t('totp.notAccepted'))}</Alert>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={activate.isPending || !code.trim()}>
            {activate.isPending ? t('totp.checking') : t('totp.activate')}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setSetup(null)}>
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
  const add = useMutation({
    mutationFn: async () => {
      const options = await withStepUp(passkeyRegistrationOptions);
      const response = await createPasskey(options);
      return registerPasskey(response, name.trim());
    },
    onSuccess: (data) => {
      setName('');
      onAdded(data.recoveryCodes, data.access_token);
    },
  });

  if (!passkeysSupported()) {
    return <p className="text-sm text-subtle">{t('passkeys.unsupported')}</p>;
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <div className="sm:w-72">
        <Input
          label={t('passkeys.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('passkeys.namePlaceholder')}
          maxLength={64}
        />
      </div>
      <Button icon={Icons.Plus} onClick={() => add.mutate()} disabled={add.isPending}>
        {add.isPending ? t('passkeys.waiting') : t('passkeys.add')}
      </Button>
      {add.isError && (
        <Alert>{getErrorMessage(add.error, t('passkeys.notRegistered'))}</Alert>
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
  const formatDate = (value: string | null) => (value ? format.date(value) : t('never'));
  const queryClient = useQueryClient();
  const { keepToken, logout } = useAuth();
  const me = usePermissions();
  const { search } = useLocation();
  const destination = consoleReturnPath(new URLSearchParams(search).get('returnTo'));
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<
    { kind: 'totp' } | { kind: 'passkey'; id: string; name: string } | null
  >(null);
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: getMfaStatus });

  const refresh = () => queryClient.invalidateQueries({ queryKey: STATUS_KEY });
  const enrolled = (newCodes: string[] | null, token?: string) => {
    if (token) keepToken(token);
    if (newCodes && newCodes.length > 0) setCodes(newCodes);
    void refresh();
  };

  const remove = useMutation({
    mutationFn: (target: NonNullable<typeof confirm>) =>
      withStepUp(() => (target.kind === 'totp' ? removeTotp() : removePasskey(target.id))),
    onSuccess: () => {
      setConfirm(null);
      void refresh();
    },
    onError: () => setConfirm(null),
  });
  const regenerate = useMutation({
    mutationFn: () => withStepUp(regenerateRecoveryCodes),
    onSuccess: (newCodes) => {
      setCodes(newCodes);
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
            <Link to={destination} className="text-sm font-medium text-accent hover:text-accent-hover">
              {t('backToConsole')}
            </Link>
          )}
          <Button size="sm" variant="secondary" icon={Icons.Logout} onClick={() => void logout()}>
            {t('signOut')}
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <div>
          <h1 className="text-xl font-semibold text-fg">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('intro')}
          </p>
        </div>

        {status.isLoading && <p className="text-sm text-subtle">{t('common:status.loading')}</p>}
        {status.isError && (
          <Alert>{getErrorMessage(status.error, t('loadFailed'))}</Alert>
        )}

        {mustEnrol && (
          <Alert variant="warning" title={t('mustEnrol.title')}>
            {t('mustEnrol.body')}
          </Alert>
        )}

        {codes && (
          <RecoveryCodesPanel
            codes={codes}
            onDone={() => setCodes(null)}
          />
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
                  <h2 className="text-base font-semibold text-fg">{t('totp.title')}</h2>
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
                <h2 className="text-base font-semibold text-fg">{t('passkeys.title')}</h2>
                <p className="text-sm text-muted">
                  {t('passkeys.hint')}
                </p>
              </div>
              {data.passkeys.length > 0 && (
                <ul className="mb-4 divide-y divide-line rounded-lg border border-line">
                  {data.passkeys.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div>
                        <div className="text-sm font-medium text-fg">{p.name ?? t('passkeys.defaultName')}</div>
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
                          setConfirm({ kind: 'passkey', id: p.id, name: p.name ?? t('passkeys.thisPasskey') })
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
                <h2 className="text-base font-semibold text-fg">{t('recovery.title')}</h2>
                <p className="mt-1 text-sm text-muted">
                  {t('recovery.remaining', { count: data.recoveryCodes.remaining })}
                </p>
                {data.recoveryCodes.oldFormat && (
                  <Alert variant="warning" className="mt-3" title={t('recovery.oldTitle')}>
                    {t('recovery.oldBody')}
                  </Alert>
                )}
                {regenerate.isError && (
                  <Alert className="mt-3">
                    {getErrorMessage(regenerate.error, t('recovery.generateFailed'))}
                  </Alert>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-3"
                  onClick={() => regenerate.mutate()}
                  disabled={regenerate.isPending}
                >
                  {t('recovery.generate')}
                </Button>
              </Card>
            )}

            {me.mcpRemoteEnabled && !mustEnrol && !me.isApiKey && <ConnectedApps username={me.username} />}
            {remove.isError && (
              <Alert>{getErrorMessage(remove.error, t('removeFailed'))}</Alert>
            )}
          </>
        )}
      </main>

      <ConfirmDialog
        isOpen={confirm !== null}
        title={confirm?.kind === 'totp' ? t('confirm.totpTitle') : t('confirm.passkeyTitle')}
        message={
          confirm?.kind === 'passkey'
            ? t('confirm.passkeyMessage', { name: confirm.name })
            : t('confirm.totpMessage')
        }
        confirmText={t('common:actions.remove')}
        confirmDisabled={remove.isPending}
        onConfirm={() => confirm && remove.mutate(confirm)}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
