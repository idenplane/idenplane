import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { consoleReturnPath } from '../auth/returnTo';
import { useAuth } from '../hooks/useAuth';
import apiClient, { isAuthInterruption } from '../api/client';
import { normalizeApiError } from '../api/errors';
import { useActionMutation } from '../hooks/useActionMutation';
import { useNotify } from '../hooks/useNotify';
import {
  loginPasskeyOptions,
  loginWithCode,
  loginWithPasskey,
  type AdminMfaMethod,
  type LoginResult,
} from '../api/adminMfa';
import { getPasskey, passkeysSupported } from '../utils/webauthn';
import { MFA_PAGE } from '../components/StepUpPrompt';
import PasswordInput from '../components/PasswordInput';
import { Alert, Button, Icons, QueryState } from '../components/ui';
import LanguageSwitch from '../components/LanguageSwitch';
import { useT, type TranslationKey } from '../i18n';

const FIELD_CLASS =
  'w-full h-11 rounded-lg border border-line-strong bg-surface px-3 text-[13.5px] text-fg outline-none transition-all duration-150 placeholder:text-subtle focus:border-accent focus:shadow-[var(--shadow-focus)]';
const LABEL_CLASS = 'mb-1.5 block text-[12.5px] font-medium text-fg';

/**
 * Where to go after signing in: the console page ProtectedRoute sent the
 * admin here from (for example /console/setup), else the dashboard. Only a
 * same-origin path under /console/ is accepted, never a URL.
 */
// eslint-disable-next-line react-refresh/only-export-components -- small pure helper, exported for its unit test.
export function returnPath(state: unknown): string {
  const from =
    typeof state === 'object' && state !== null
      ? (state as { from?: unknown }).from
      : undefined;
  return consoleReturnPath(from);
}

/** The second step of a sign-in: which factor the admin answers with. */
interface SecondStep {
  mfaToken: string;
  methods: AdminMfaMethod[];
  method: 'totp' | 'recovery';
}

/** What a refused second-step answer means for the admin. */
function secondStepError(err: unknown): {
  message: TranslationKey<'login'>;
  restart: boolean;
} {
  const response = (
    err as { response?: { status?: number; data?: { message?: unknown } } }
  ).response;
  const message =
    typeof response?.data?.message === 'string' ? response.data.message : '';
  if (response?.status === 429) {
    return { message: 'errors.tooManyAttemptsRestart', restart: true };
  }
  if (/expired|too many attempts|already completed/i.test(message)) {
    return { message: 'errors.expired', restart: true };
  }
  return { message: 'errors.secondFactorRejected', restart: false };
}

export default function LoginPage() {
  const { t, rich } = useT('login');
  const [mode, setMode] = useState<'credentials' | 'apikey'>('credentials');
  const [second, setSecond] = useState<SecondStep | null>(null);
  const [code, setCode] = useState('');
  const [typedUsername, setUsername] = useState<string>();
  const [typedPassword, setPassword] = useState<string>();
  const [apiKey, setApiKey] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const notify = useNotify();
  const { keepToken, clearAuthState } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const requestedPath = new URLSearchParams(location.search).get('returnTo');
  const destination =
    requestedPath === null
      ? returnPath(location.state)
      : consoleReturnPath(requestedPath);

  // Demo defaults can arrive after the visitor started typing.
  const demo = useQuery({
    queryKey: ['login', 'demo-info'],
    meta: { feedback: 'local' },
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const { data } = await apiClient.get<{
        demo: boolean;
        username?: string;
        password?: string;
      }>('/auth/demo-info');
      return data;
    },
  });
  const isDemo = demo.data?.demo;
  const username =
    typedUsername ?? (isDemo ? demo.data?.username : undefined) ?? '';
  const password =
    typedPassword ?? (isDemo ? demo.data?.password : undefined) ?? '';

  const login = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: async (
      action: 'signIn' | 'code' | 'passkey',
    ): Promise<LoginResult> => {
      if (action === 'signIn') {
        clearAuthState();
        // The boolean API-key login helper discards rate limits and network failures.
        const { data } =
          mode === 'credentials'
            ? await apiClient.post<LoginResult>('/auth/login', {
                username,
                password,
              })
            : await apiClient.post<LoginResult>('/auth/login-with-api-key', {
                apiKey,
              });
        return data;
      }
      const challenge = second!;
      const access =
        action === 'code'
          ? await loginWithCode(
              challenge.mfaToken,
              challenge.method,
              code.trim(),
            )
          : await loginWithPasskey(
              challenge.mfaToken,
              await getPasskey(await loginPasskeyOptions(challenge.mfaToken)),
            );
      return { access_token: access };
    },
    onSuccess: (result) => {
      if ('mfa_required' in result) {
        setSecond({
          mfaToken: result.mfa_token,
          methods: result.methods,
          method: result.methods.includes('totp') ? 'totp' : 'recovery',
        });
        setPassword('');
      } else if (result.access_token) {
        keepToken(result.access_token);
        notify('success', ['login', 'signedIn']);
        if (result.mfa_enrolment_required) {
          navigate(
            destination === '/console'
              ? MFA_PAGE
              : `${MFA_PAGE}?${new URLSearchParams({ returnTo: destination })}`,
          );
        } else {
          navigate(destination, { replace: true });
        }
      }
    },
    onError: (error, action) => {
      if (action === 'signIn' || isAuthInterruption(error)) return;
      if (secondStepError(error).restart) {
        setSecond(null);
        setPassword('');
      }
      setCode('');
    },
  });
  const loading = login.isPending;
  const failure =
    login.error && !isAuthInterruption(login.error)
      ? normalizeApiError(login.error)
      : null;
  function errorMessage() {
    if (
      login.isSuccess &&
      !('mfa_required' in login.data) &&
      !login.data.access_token
    )
      return t('common:errors.generic');
    if (!failure) return;
    if (
      failure.kind === 'network' ||
      failure.kind === 'server' ||
      failure.kind === 'forbidden'
    )
      return failure.message;
    if (login.variables !== 'signIn')
      return t(secondStepError(login.error).message);
    if (failure.kind === 'rateLimited') return t('errors.tooManyAttempts');
    if (failure.kind === 'unauthorized')
      return t(
        mode === 'apikey'
          ? 'errors.invalidApiKey'
          : 'errors.invalidCredentials',
      );
    return failure.message;
  }
  const error = errorMessage();
  const field = (name: string) => {
    const invalid =
      failure?.fieldErrors[name] ||
      (failure?.kind === 'unauthorized' &&
        !secondStepError(login.error).restart);
    return {
      'aria-invalid': !!invalid,
      'aria-describedby': invalid ? 'login-error' : undefined,
      'aria-description': failure?.fieldErrors[name]?.join(' '),
      disabled: loading,
    };
  };
  useEffect(() => {
    if (login.error)
      formRef.current
        ?.querySelector<HTMLInputElement>('[aria-invalid="true"]')
        ?.focus();
  }, [login.error]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (second) {
      if (code.trim()) login.mutate('code');
    } else if (mode === 'credentials' ? username && password : apiKey) {
      login.mutate('signIn');
    }
  }

  function toggleMode() {
    login.reset();
    clearAuthState();
    setMode(mode === 'credentials' ? 'apikey' : 'credentials');
  }

  return (
    <div className="grid min-h-screen bg-canvas lg:grid-cols-2">
      {/* LEFT — form */}
      <div className="flex flex-col justify-between px-6 py-10 sm:px-12 lg:px-16">
        {/* Brand */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Icons.IpMark size={32} fg="var(--fg)" accent="#10b981" />
            <div>
              <div
                className="text-[15px] font-semibold tracking-[-0.01em] text-fg"
                translate="no"
              >
                idenplane
              </div>
              <div className="font-mono text-[10.5px] text-subtle">
                {t('brand.tagline')}
              </div>
            </div>
          </div>
          <LanguageSwitch />
        </div>

        {/* Form */}
        <div className="mx-auto w-full max-w-[380px] py-10">
          <div className="mb-7">
            <div className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-subtle">
              {t('eyebrow')}
            </div>
            <h1 className="text-2xl font-bold tracking-[-0.02em] text-fg">
              {t('title')}
            </h1>
            <p className="mt-2 text-sm text-muted">
              {second
                ? t('subtitle.secondFactor')
                : mode === 'credentials'
                  ? t('subtitle.credentials')
                  : t('subtitle.apiKey')}
            </p>
          </div>

          {mode === 'credentials' && !second && (
            <QueryState
              query={demo}
              loading={t('common:status.loading')}
              failed={t('demo.failed')}
            >
              {isDemo && (
                <div className="mb-5 flex gap-3 rounded-xl border border-emerald/30 bg-emerald-soft p-3.5">
                  <Icons.Terminal className="mt-0.5 h-[18px] w-[18px] shrink-0 text-emerald" />
                  <div className="text-[13px] leading-relaxed">
                    <div className="font-semibold text-fg">
                      {t('demo.title')}
                    </div>
                    <span className="text-muted">
                      {rich('demo.message', {
                        b: (chunks) => (
                          <span className="font-medium">{chunks}</span>
                        ),
                      })}
                    </span>
                  </div>
                </div>
              )}
            </QueryState>
          )}
          {second ? (
            <form
              ref={formRef}
              onSubmit={handleSubmit}
              className="flex flex-col gap-4"
              aria-label={t('secondFactor.formLabel')}
            >
              <p className="text-sm text-muted">
                {second.method === 'totp'
                  ? t('secondFactor.totpHint')
                  : t('secondFactor.recoveryHint')}
              </p>
              {(second.methods.includes('totp') ||
                second.methods.includes('recovery')) && (
                <div>
                  <label htmlFor="mfa-code" className={LABEL_CLASS}>
                    {second.method === 'totp'
                      ? t('secondFactor.totpLabel')
                      : t('secondFactor.recoveryLabel')}
                  </label>
                  <input
                    id="mfa-code"
                    {...field('code')}
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoComplete="one-time-code"
                    inputMode={second.method === 'totp' ? 'numeric' : 'text'}
                    placeholder={
                      second.method === 'totp'
                        ? '123456'
                        : 'xxxxxx-xxxxxx-xxxxxx-xxxxxx'
                    }
                    dir="ltr"
                    autoFocus
                    className={FIELD_CLASS}
                  />
                </div>
              )}

              {error && <Alert id="login-error">{error}</Alert>}

              <Button
                type="submit"
                size="lg"
                full
                loading={loading && login.variables === 'code'}
                loadingLabel={t('verifying')}
                disabled={loading || !code.trim()}
                iconRight={Icons.ArrowR}
              >
                {t('common:actions.verify')}
              </Button>
              {second.methods.includes('passkey') && passkeysSupported() && (
                <Button
                  type="button"
                  size="lg"
                  full
                  variant="secondary"
                  icon={Icons.Keys}
                  onClick={() => login.mutate('passkey')}
                  loading={loading && login.variables === 'passkey'}
                  disabled={loading}
                >
                  {t('secondFactor.usePasskey')}
                </Button>
              )}
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                {second.methods.includes('totp') &&
                  second.methods.includes('recovery') && (
                    <button
                      type="button"
                      disabled={loading}
                      className="font-medium text-accent hover:text-accent-hover"
                      onClick={() => {
                        setCode('');
                        login.reset();
                        setSecond({
                          ...second,
                          method:
                            second.method === 'totp' ? 'recovery' : 'totp',
                        });
                      }}
                    >
                      {second.method === 'totp'
                        ? t('secondFactor.useRecoveryCode')
                        : t('secondFactor.useAuthenticator')}
                    </button>
                  )}
                <button
                  type="button"
                  disabled={loading}
                  className="font-medium text-muted hover:text-fg"
                  onClick={() => {
                    setSecond(null);
                    setCode('');
                    login.reset();
                  }}
                >
                  {t('secondFactor.startOver')}
                </button>
              </div>
            </form>
          ) : (
            <form
              ref={formRef}
              onSubmit={handleSubmit}
              className="flex flex-col gap-4"
            >
              {mode === 'credentials' ? (
                <>
                  <div>
                    <label htmlFor="username" className={LABEL_CLASS}>
                      {t('fields.username')}
                    </label>
                    <input
                      id="username"
                      {...field('username')}
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required
                      placeholder={t('fields.usernamePlaceholder')}
                      className={FIELD_CLASS}
                    />
                  </div>
                  <div>
                    <label htmlFor="password" className={LABEL_CLASS}>
                      {t('fields.password')}
                    </label>
                    <PasswordInput
                      id="password"
                      {...field('password')}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      placeholder={t('fields.passwordPlaceholder')}
                      className={FIELD_CLASS}
                    />
                  </div>
                </>
              ) : (
                <div>
                  <label htmlFor="apiKey" className={LABEL_CLASS}>
                    {t('fields.apiKey')}
                  </label>
                  <PasswordInput
                    id="apiKey"
                    {...field('apiKey')}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    required
                    placeholder={t('fields.apiKeyPlaceholder')}
                    dir="ltr"
                    className={FIELD_CLASS}
                  />
                </div>
              )}

              {error && <Alert id="login-error">{error}</Alert>}

              <Button
                type="submit"
                size="lg"
                full
                loading={loading}
                loadingLabel={t('verifying')}
                disabled={
                  loading ||
                  (mode === 'credentials' ? !username || !password : !apiKey)
                }
                iconRight={Icons.ArrowR}
                className="mt-1"
              >
                {t('signIn')}
              </Button>
            </form>
          )}

          <div
            className="mt-5 border-t border-line pt-5 text-center"
            hidden={!!second}
          >
            <button
              type="button"
              disabled={loading}
              onClick={toggleMode}
              className="text-sm font-medium text-accent transition-colors hover:text-accent-hover"
            >
              {mode === 'credentials'
                ? t('switchToApiKey')
                : t('switchToCredentials')}
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="text-[11.5px] text-subtle">
          <span>{t('footer')}</span>
        </div>
      </div>

      {/* RIGHT — showcase (decorative, hidden on small screens) */}
      <div className="relative hidden overflow-hidden border-s border-line bg-sunken lg:flex lg:flex-col lg:justify-center lg:p-16">
        <div className="mx-auto w-full max-w-[460px]">
          <div className="mb-3.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-subtle">
            {t('showcase.eyebrow')}
          </div>
          <h2 className="text-balance text-[34px] font-bold leading-[1.1] tracking-[-0.025em] text-fg">
            {rich('showcase.headline', {
              em: (chunks) => <span className="text-emerald">{chunks}</span>,
            })}
          </h2>
          <p className="mt-4 text-[15px] leading-relaxed text-muted">
            {t('showcase.features')}
          </p>

          {/* Fake terminal */}
          <div
            className="mt-7 overflow-hidden rounded-xl border border-line bg-surface shadow-pop"
            dir="ltr"
            translate="no"
          >
            <div className="flex items-center gap-1.5 border-b border-line bg-sunken px-3.5 py-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#ef4444]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#f59e0b]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#10b981]" />
              <span className="ms-2.5 font-mono text-[11px] text-subtle">
                ~/idenplane
              </span>
            </div>
            <div className="p-4 font-mono text-[12.5px] leading-[1.7] text-fg">
              <div>
                <span className="text-accent">$</span> docker compose up -d
              </div>
              <div className="text-subtle">
                ✓ idenplane-server&nbsp;&nbsp;
                <span className="text-success">healthy</span>
              </div>
              <div className="text-subtle">
                ✓ idenplane-db&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
                <span className="text-success">healthy</span>
              </div>
              <div className="mt-1.5 text-subtle">
                → Console:{' '}
                <span className="text-accent">
                  http://localhost:3000/console
                </span>
              </div>
            </div>
          </div>

          {/* Stats */}
          <div className="mt-5 grid grid-cols-3 gap-3">
            {[
              { v: '10', l: t('showcase.sdks') },
              { v: '~150', l: t('showcase.ram') },
              { v: '30s', l: t('showcase.coldBoot') },
            ].map((s) => (
              <div
                key={s.l}
                className="rounded-xl border border-line bg-surface p-3.5"
              >
                <div className="text-2xl font-bold tracking-[-0.02em] text-fg">
                  <bdi dir="ltr">{s.v}</bdi>
                </div>
                <div className="mt-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-subtle">
                  {s.l}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
