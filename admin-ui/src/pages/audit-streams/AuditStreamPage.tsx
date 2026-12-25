import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createAuditStream,
  deleteAuditStream,
  getAuditStream,
  updateAuditStream,
  type AuditStream,
  type StreamSettings,
  type StreamType,
} from '../../api/auditStreams';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import ConfirmDialog from '../../components/ConfirmDialog';
import { SECRET_PLACEHOLDER } from '../../components/PasswordInput';
import {
  Alert,
  Button,
  Card,
  Input,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';

const SELECT =
  'mt-1.5 block h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg';

export default function AuditStreamPage() {
  const { name, id } = useParams<{ name: string; id: string }>();
  const { t } = useT('audit-streams');
  const canWrite = useCanWriteRealm();
  const query = useQuery({
    queryKey: ['audit-streams', name, id],
    queryFn: () => getAuditStream(name!, id!),
    enabled: !!name && !!id,
    meta: { feedback: 'local' },
  });

  if (!id) return <StreamForm key={name} realm={name!} canWrite={canWrite} />;
  return (
    <QueryState
      query={query}
      loading={t('loading')}
      failed={t('failed')}
      notFound={t('notFound')}
    >
      {query.data && (
        <StreamForm
          key={`${name}/${id}`}
          realm={name!}
          stream={query.data}
          canWrite={canWrite}
        />
      )}
    </QueryState>
  );
}

function StreamForm({
  realm,
  stream,
  canWrite,
}: {
  realm: string;
  stream?: AuditStream;
  canWrite: boolean;
}) {
  const { t } = useT('audit-streams');
  const format = useFormat();
  const notify = useNotify();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const [confirm, setConfirm] = useState<'save' | 'delete'>();
  const [name, setName] = useState(stream?.name ?? '');
  const [enabled, setEnabled] = useState(stream?.enabled ?? true);
  const [type, setType] = useState<StreamType>(stream?.streamType ?? 'http');
  const [url, setUrl] = useState(stream?.url ?? '');
  const [host, setHost] = useState(stream?.syslogHost ?? '');
  const [port, setPort] = useState(String(stream?.syslogPort ?? 514));
  const [protocol, setProtocol] = useState(stream?.syslogProtocol ?? 'udp');
  const [facility, setFacility] = useState(
    String(stream?.syslogFacility ?? 16),
  );
  const [headers, setHeaders] = useState(() =>
    (stream?.headerNames ?? []).map((name, id) => ({
      id,
      name,
      value: '',
      saved: true,
    })),
  );
  const nextId = useRef(headers.length);
  const http = type === 'http';
  const urlChanged = http && !!stream && stream.url !== url;
  const changedHeaders =
    http &&
    (headers.length !== (stream?.headerNames.length ?? 0) ||
      headers.some((h) => !h.saved || h.value));
  const invalidHeaders = headers.map((h) => {
    if (
      !h.saved &&
      (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(h.name) ||
        headers.some(
          (other) =>
            other.id !== h.id &&
            other.name.toLowerCase() === h.name.toLowerCase(),
        ))
    )
      return { name: t('invalidName') };
    if (h.value.includes(SECRET_PLACEHOLDER))
      return { value: t('invalidValue') };
    if (h.saved && !h.value && urlChanged) return { value: t('replace') };
  });
  const listPath = `/console/realms/${encodeURIComponent(realm)}/audit-streams`;
  function finish() {
    queryClient.invalidateQueries({
      queryKey: ['audit-streams', realm],
      exact: true,
    });
    if (stream)
      queryClient.removeQueries({
        queryKey: ['audit-streams', realm, stream.id],
      });
    navigate(listPath);
  }
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteAuditStream(realm, stream!.id),
    onSuccess: () => {
      notify('success', ['audit-streams', 'deleted']);
      finish();
    },
  });
  const save = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => {
      const body: StreamSettings = { name: name.trim(), enabled };
      if (http) {
        if (!stream || urlChanged) body.url = url;
        if (changedHeaders)
          body.httpHeaders = Object.fromEntries(
            headers.map((h) => [h.name, h.value || SECRET_PLACEHOLDER]),
          );
      } else {
        if (!stream || host !== stream.syslogHost) body.syslogHost = host;
        body.syslogPort = Number(port);
        body.syslogProtocol = protocol;
        body.syslogFacility = Number(facility);
      }
      return stream
        ? updateAuditStream(realm, stream.id, body)
        : createAuditStream(realm, { ...body, streamType: type });
    },
    onSuccess: () => {
      notify('success', [
        'audit-streams',
        stream ? 'updatedNotice' : 'created',
      ]);
      finish();
    },
  });
  // HTTP validation must not echo submitted header values in a live alert.
  const failure =
    save.isError && !isAuthInterruption(save.error)
      ? normalizeApiError(save.error, http ? undefined : {})
      : null;
  const errors = failure?.fieldErrors ?? {};
  useEffect(() => {
    if (!confirm && save.isError)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [save.isError, save.error, confirm]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || confirm || !name.trim()) return;
    if (http && invalidHeaders.some(Boolean)) {
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
      return;
    }
    const newDestination = http
      ? urlChanged
      : stream &&
        (host !== stream.syslogHost ||
          Number(port) !== (stream.syslogPort ?? 514) ||
          protocol !== stream.syslogProtocol);
    if (
      stream &&
      (newDestination || changedHeaders || stream.enabled !== enabled)
    )
      setConfirm('save');
    else save.mutate();
  }
  const busy = save.isPending || remove.isPending;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-fg">
          {stream ? t('detail') : t('create')}
        </h1>
        {stream && canWrite && (
          <Button
            variant="danger"
            loading={remove.isPending}
            disabled={busy}
            onClick={() => setConfirm('delete')}
          >
            {t('common:actions.delete')}
          </Button>
        )}
      </div>
      {stream && (
        <p className="text-sm text-muted">
          <Ltr>{stream.id}</Ltr> ·{' '}
          {t('createdAt', { time: format.dateTime(stream.createdAt) })}
        </p>
      )}
      <Card>
        <form ref={formRef} onSubmit={submit} className="space-y-5">
          <fieldset disabled={!canWrite || busy} className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label={t('name')}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                error={errors.name?.join(' ')}
              />
              <label className="text-sm text-fg">
                {t('type')}
                <select
                  className={SELECT}
                  disabled={!!stream}
                  aria-invalid={!!errors.streamType}
                  aria-describedby="stream-type-error"
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value === 'http' ? 'http' : 'syslog');
                    setHeaders([]);
                    save.reset();
                  }}
                >
                  <option value="http">{t('http')}</option>
                  <option value="syslog">{t('syslog')}</option>
                </select>
                <span id="stream-type-error" className="text-xs text-danger">
                  {errors.streamType?.join(' ')}
                </span>
              </label>
            </div>
            {http ? (
              <div className="space-y-4">
                <Input
                  label={t('url')}
                  dir="ltr"
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  error={errors.url?.join(' ')}
                  hint={t('urlHint')}
                />
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-fg">{t('headers')}</h2>
                  {canWrite && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setHeaders([
                          ...headers,
                          {
                            id: nextId.current++,
                            name: '',
                            value: '',
                            saved: false,
                          },
                        ])
                      }
                    >
                      {t('add')}
                    </Button>
                  )}
                </div>
                {headers.length > 0 && (
                  <p className="text-sm text-muted">{t('headersHint')}</p>
                )}
                {headers.map((h, index) => {
                  const error = invalidHeaders[index];
                  const edit = (patch: { name?: string; value?: string }) =>
                    setHeaders(
                      headers.map((item) =>
                        item.id === h.id ? { ...item, ...patch } : item,
                      ),
                    );
                  return (
                    <div key={h.id} className="flex flex-wrap items-end gap-2">
                      <Input
                        dir="ltr"
                        required
                        label={t('headerName')}
                        value={h.name}
                        readOnly={h.saved}
                        onChange={(e) => edit({ name: e.target.value })}
                        error={error?.name}
                      />
                      <Input
                        dir="ltr"
                        type="password"
                        autoComplete="new-password"
                        required={!h.saved}
                        label={h.saved ? t('replacement') : t('value')}
                        value={h.value}
                        placeholder={h.saved ? SECRET_PLACEHOLDER : undefined}
                        onChange={(e) => edit({ value: e.target.value })}
                        error={
                          error?.value ??
                          errors['httpHeaders.' + h.name]?.join(' ')
                        }
                      />
                      {canWrite && (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() =>
                            setHeaders(
                              headers.filter((item) => item.id !== h.id),
                            )
                          }
                        >
                          {t('common:actions.remove')}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  dir="ltr"
                  label={t('host')}
                  required
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  error={errors.syslogHost?.join(' ')}
                />
                <Input
                  type="number"
                  label={t('port')}
                  min={1}
                  max={65535}
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  error={errors.syslogPort?.join(' ')}
                />
                <label className="text-sm text-fg">
                  {t('protocol')}
                  <select
                    className={SELECT}
                    value={protocol}
                    aria-invalid={!!errors.syslogProtocol}
                    aria-describedby="protocol-error"
                    onChange={(e) =>
                      setProtocol(e.target.value === 'tcp' ? 'tcp' : 'udp')
                    }
                  >
                    <option value="udp">{t('udp')}</option>
                    <option value="tcp">{t('tcp')}</option>
                  </select>
                  <span id="protocol-error" className="text-xs text-danger">
                    {errors.syslogProtocol?.join(' ')}
                  </span>
                </label>
                <Input
                  type="number"
                  min={0}
                  max={23}
                  label={t('facility')}
                  required
                  value={facility}
                  onChange={(e) => setFacility(e.target.value)}
                  error={errors.syslogFacility?.join(' ')}
                />
              </div>
            )}
            <label className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={enabled}
                aria-invalid={!!errors.enabled}
                aria-describedby="enabled-error"
                onChange={(e) => setEnabled(e.target.checked)}
              />
              {t('common:status.enabled')}
              <span id="enabled-error" className="text-xs text-danger">
                {errors.enabled?.join(' ')}
              </span>
            </label>
            <p className="text-sm text-muted">
              {t(canWrite ? 'description' : 'readOnly')}
            </p>
          </fieldset>
          {failure && !confirm && <Alert>{failure.message}</Alert>}
          <div className="flex justify-end gap-3">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => navigate(listPath)}
            >
              {t(canWrite ? 'common:actions.cancel' : 'common:actions.back')}
            </Button>
            {canWrite && (
              <Button
                type="submit"
                loading={save.isPending}
                disabled={!name.trim() || busy}
              >
                {t(
                  stream
                    ? 'common:actions.saveChanges'
                    : 'common:actions.create',
                )}
              </Button>
            )}
          </div>
        </form>
      </Card>
      {confirm && (
        <ConfirmDialog
          isOpen
          title={t(confirm === 'delete' ? 'deleteTitle' : 'changeTitle')}
          message={
            confirm === 'delete'
              ? t('deleteMessage', { name: stream!.name })
              : t('changeMessage')
          }
          onConfirm={() =>
            confirm === 'delete' ? remove.mutateAsync() : save.mutateAsync()
          }
          onClose={() => setConfirm(undefined)}
        />
      )}
    </div>
  );
}
