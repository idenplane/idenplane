import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PERMISSION_RESOURCES,
  READ_ONLY_PRESET,
  createAdminApiKey,
  listAdminApiKeys,
  permissionsOf,
  revokeAdminApiKey,
  rotateAdminApiKey,
  updateAdminApiKey,
  type AdminApiKey,
  type PermissionLevel,
  type PermissionResource,
} from '../../api/adminApiKeys';
import { getAllRealms } from '../../api/realms';
import { Alert, Badge, Button, Card, Input, Ltr } from '../../components/ui';
import { useFormat, useT, type TranslationKey } from '../../i18n';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { withStepUp } from '../../utils/stepUp';

const MASTER = 'master';
/** Documentation ranges only (RFC 5737 / RFC 3849). */
const IP_EXAMPLE = '203.0.113.0/24, 2001:db8::/32';

type Levels = Partial<Record<PermissionResource, PermissionLevel>>;

/** "a, b" → ["a", "b"]. */
function addressList(value: string): string[] {
  return value
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
}

/** The `yyyy-mm-dd` of an ISO time, in local time, for a date input. */
function dateInput(value: string | null): string {
  if (!value) return '';
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** How long the old secret keeps working after a rotation. */
const GRACE_OPTIONS = [
  { seconds: 0, label: 'rotate.grace.none' },
  { seconds: 300, label: 'rotate.grace.fiveMinutes' },
  { seconds: 3600, label: 'rotate.grace.oneHour' },
  { seconds: 86_400, label: 'rotate.grace.oneDay' },
] as const;

/** A date and time, or "never". */
function useDateOrNever() {
  const { t } = useT('admin-api-keys');
  const format = useFormat();
  return (value: string | null) =>
    value ? format.dateTime(value) : t('never');
}

/**
 * Edits a key: name, description, addresses, an earlier expiry. The
 * permissions and realms are not editable (create another key).
 */
function EditKeyForm({
  apiKey,
  onDone,
}: {
  apiKey: AdminApiKey;
  onDone: () => void;
}) {
  const { t } = useT('admin-api-keys');
  const queryClient = useQueryClient();
  const [name, setName] = useState(apiKey.name);
  const [description, setDescription] = useState(apiKey.description ?? '');
  const [ips, setIps] = useState(apiKey.allowedIps.join(', '));
  const [expires, setExpires] = useState(dateInput(apiKey.expiresAt));

  const save = useMutation({
    mutationFn: () => {
      const body: Parameters<typeof updateAdminApiKey>[1] = {};
      if (name.trim() !== apiKey.name) body.name = name.trim();
      if (description.trim() !== (apiKey.description ?? '')) {
        body.description = description.trim();
      }
      const list = addressList(ips);
      if (list.join(',') !== apiKey.allowedIps.join(',')) {
        body.allowedIps = list;
      }
      if (expires && expires !== dateInput(apiKey.expiresAt)) {
        body.expiresAt = new Date(`${expires}T23:59:59`).toISOString();
      }
      return withStepUp(() => updateAdminApiKey(apiKey.id, body));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-api-keys'] });
      onDone();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) save.mutate();
  };

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 border-t border-line pt-3"
      data-testid={`edit-admin-api-key-${apiKey.name}`}
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Input
          label={t('form.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
        />
        <Input
          label={t('form.description')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={500}
        />
        <Input
          label={t('form.addresses')}
          value={ips}
          onChange={(e) => setIps(e.target.value)}
          placeholder={IP_EXAMPLE}
          dir="ltr"
          hint={t('form.addressesHint')}
        />
        <Input
          label={t('form.expires')}
          type="date"
          value={expires}
          onChange={(e) => setExpires(e.target.value)}
          max={dateInput(apiKey.expiresAt) || undefined}
          hint={t('edit.expiresHint')}
        />
      </div>
      <p className="text-xs text-subtle">{t('edit.fixedAccess')}</p>
      {save.isError && (
        <Alert>{getErrorMessage(save.error, t('edit.saveFailed'))}</Alert>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!name.trim() || save.isPending}
        >
          {save.isPending
            ? t('common:status.saving')
            : t('common:actions.save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t('common:actions.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** Rotates a key's secret, with an optional grace period for the old one. */
function RotateKeyForm({
  apiKey,
  onRotated,
  onDone,
}: {
  apiKey: AdminApiKey;
  onRotated: (name: string, key: string) => void;
  onDone: () => void;
}) {
  const { t } = useT('admin-api-keys');
  const queryClient = useQueryClient();
  const [grace, setGrace] = useState(0);
  const rotate = useMutation({
    mutationFn: () => withStepUp(() => rotateAdminApiKey(apiKey.id, grace)),
    onSuccess: (rotated) => {
      void queryClient.invalidateQueries({ queryKey: ['admin-api-keys'] });
      onRotated(rotated.name, rotated.key);
      onDone();
    },
  });
  return (
    <div
      className="mt-3 space-y-3 border-t border-line pt-3"
      data-testid={`rotate-admin-api-key-${apiKey.name}`}
    >
      <p className="text-sm text-muted">{t('rotate.description')}</p>
      <label className="flex items-center gap-2 text-sm text-fg">
        {t('rotate.currentSecret')}
        <select
          aria-label={t('rotate.graceLabel')}
          value={grace}
          onChange={(e) => setGrace(Number(e.target.value))}
          className="rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
        >
          {GRACE_OPTIONS.map((o) => (
            <option key={o.seconds} value={o.seconds}>
              {t(o.label)}
            </option>
          ))}
        </select>
      </label>
      {rotate.isError && (
        <Alert>{getErrorMessage(rotate.error, t('rotate.failed'))}</Alert>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() => rotate.mutate()}
          disabled={rotate.isPending}
        >
          {rotate.isPending ? t('rotate.rotating') : t('rotate.submit')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t('common:actions.cancel')}
        </Button>
      </div>
    </div>
  );
}

/** The form that creates a key. Calls `onCreated` with the key value, shown once. */
function CreateKeyForm({
  onCreated,
}: {
  onCreated: (name: string, key: string) => void;
}) {
  const { t } = useT('admin-api-keys');
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [levels, setLevels] = useState<Levels>({});
  const [allRealms, setAllRealms] = useState(false);
  const [realms, setRealms] = useState<Set<string>>(new Set());
  const [expires, setExpires] = useState('');
  const [ips, setIps] = useState('');
  const realmList = useQuery({ queryKey: ['realms'], queryFn: getAllRealms });
  const realmNames = (realmList.data ?? [])
    .map((r) => r.name)
    .filter((n) => n !== MASTER)
    .sort();

  const create = useMutation({
    mutationFn: () =>
      withStepUp(() =>
        createAdminApiKey({
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          permissions: permissionsOf(levels),
          ...(allRealms ? { allRealms: true } : { realms: [...realms].sort() }),
          ...(expires
            ? { expiresAt: new Date(`${expires}T23:59:59`).toISOString() }
            : {}),
          ...(ips.trim() ? { allowedIps: addressList(ips) } : {}),
        }),
      ),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['admin-api-keys'] });
      onCreated(created.name, created.key);
      setName('');
      setDescription('');
      setLevels({});
      setRealms(new Set());
      setAllRealms(false);
      setExpires('');
      setIps('');
    },
  });

  const toggleRealm = (realm: string) =>
    setRealms((prev) => {
      const next = new Set(prev);
      if (next.has(realm)) next.delete(realm);
      else next.add(realm);
      return next;
    });

  const permissions = permissionsOf(levels);
  const ready =
    name.trim().length > 0 &&
    permissions.length > 0 &&
    (allRealms || realms.size > 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) create.mutate();
  };

  return (
    <Card padding="sm" data-testid="create-admin-api-key">
      <form onSubmit={submit} className="space-y-4">
        <h2 className="text-sm font-semibold text-fg">{t('create.title')}</h2>
        <Input
          label={t('form.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="mcp-support-agent"
          dir="ltr"
          maxLength={100}
        />
        <Input
          label={t('create.description')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('create.descriptionPlaceholder')}
          maxLength={500}
        />

        <fieldset>
          <legend className="mb-2 flex flex-wrap items-center gap-2 text-[12.5px] font-medium text-fg">
            {t('create.permissions')}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setLevels({ ...READ_ONLY_PRESET })}
            >
              {t('create.readOnlyPreset')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setLevels({})}
            >
              {t('create.clear')}
            </Button>
          </legend>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {PERMISSION_RESOURCES.map((r) => (
              <label
                key={r.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span>
                  <span className="text-fg">{t(`resources.${r.id}`)}</span>
                  {r.hint && (
                    <span className="block text-xs text-subtle">
                      {t(
                        `resourceHints.${r.id}` as TranslationKey<'admin-api-keys'>,
                      )}
                    </span>
                  )}
                </span>
                <select
                  aria-label={t('create.permissionLabel', {
                    resource: t(`resources.${r.id}`),
                  })}
                  value={levels[r.id] ?? 'none'}
                  onChange={(e) =>
                    setLevels((prev) => ({
                      ...prev,
                      [r.id]: e.target.value as PermissionLevel,
                    }))
                  }
                  className="rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
                >
                  <option value="none">{t('level.none')}</option>
                  <option value="read">{t('level.read')}</option>
                  <option value="write">{t('level.write')}</option>
                </select>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-[12.5px] font-medium text-fg">
            {t('create.realms')}
          </legend>
          <label className="mb-2 flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={allRealms}
              onChange={(e) => setAllRealms(e.target.checked)}
            />
            {t('create.allRealms')}
          </label>
          {!allRealms && (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {realmNames.map((realm) => (
                <label
                  key={realm}
                  className="flex items-center gap-2 font-mono text-[12.5px] text-fg"
                >
                  <input
                    type="checkbox"
                    checked={realms.has(realm)}
                    onChange={() => toggleRealm(realm)}
                  />
                  <Ltr>{realm}</Ltr>
                </label>
              ))}
              {realmNames.length === 0 && (
                <p className="text-sm text-subtle">{t('create.noRealms')}</p>
              )}
            </div>
          )}
        </fieldset>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Input
            label={t('create.expires')}
            type="date"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            hint={t('create.expiresHint')}
          />
          <Input
            label={t('create.addresses')}
            value={ips}
            onChange={(e) => setIps(e.target.value)}
            placeholder={IP_EXAMPLE}
            dir="ltr"
            hint={t('form.addressesHint')}
          />
        </div>

        {create.isError && (
          <Alert>{getErrorMessage(create.error, t('create.failed'))}</Alert>
        )}
        <Button type="submit" disabled={!ready || create.isPending}>
          {create.isPending ? t('create.creating') : t('create.submit')}
        </Button>
      </form>
    </Card>
  );
}

function StatusBadge({ status }: { status: AdminApiKey['status'] }) {
  const { t } = useT('admin-api-keys');
  if (status === 'active')
    return (
      <Badge variant="success" size="sm">
        {t('status.active')}
      </Badge>
    );
  if (status === 'expired')
    return (
      <Badge variant="warning" size="sm">
        {t('status.expired')}
      </Badge>
    );
  return (
    <Badge variant="danger" size="sm">
      {t('status.revoked')}
    </Badge>
  );
}

/**
 * Super-admin only: scoped admin API keys. Each key is limited to some
 * permissions and realms, optionally to an expiry and to addresses. The key
 * is shown once, when it is created or rotated. Name, description,
 * addresses and an earlier expiry can be edited; permissions and realms
 * cannot.
 */
export default function AdminApiKeysPage() {
  const { t, rich } = useT('admin-api-keys');
  const formatDate = useDateOrNever();
  const queryClient = useQueryClient();
  const keys = useQuery({
    queryKey: ['admin-api-keys'],
    queryFn: listAdminApiKeys,
  });
  const [created, setCreated] = useState<{
    name: string;
    key: string;
    rotated?: boolean;
  } | null>(null);
  /** The key being edited or rotated, and how. */
  const [open, setOpen] = useState<{
    id: string;
    mode: 'edit' | 'rotate';
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<AdminApiKey | null>(null);
  const revoke = useMutation({
    mutationFn: (key: AdminApiKey) => revokeAdminApiKey(key.id),
    onSuccess: () => {
      setRevoking(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-api-keys'] });
    },
    onError: () => setRevoking(null),
  });

  const copy = () => {
    if (!created) return;
    void navigator.clipboard.writeText(created.key).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-fg">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted">
          {rich('subtitle', { code: (chunks) => <code>{chunks}</code> })}
        </p>
      </div>

      {created && (
        <Alert
          variant="success"
          title={t(created.rotated ? 'shown.rotated' : 'shown.created', {
            name: created.name,
          })}
        >
          <p>{t('shown.copyNow')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code
              data-testid="created-admin-api-key"
              className="break-all rounded bg-sunken px-2 py-1 font-mono text-[12.5px]"
            >
              {created.key}
            </code>
            <Button size="sm" variant="secondary" onClick={copy}>
              {copied ? t('common:status.copied') : t('common:actions.copy')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>
              {t('shown.done')}
            </Button>
          </div>
        </Alert>
      )}

      <CreateKeyForm
        onCreated={(name, key) => {
          setCopied(false);
          setCreated({ name, key });
        }}
      />

      {keys.isError && (
        <Alert>{getErrorMessage(keys.error, t('loadFailed'))}</Alert>
      )}
      {revoke.isError && (
        <Alert>{getErrorMessage(revoke.error, t('revoke.failed'))}</Alert>
      )}
      {keys.isLoading && (
        <p className="text-sm text-subtle">{t('common:status.loading')}</p>
      )}

      <div className="space-y-3">
        {keys.data?.map((key) => (
          <Card
            key={key.id}
            padding="sm"
            data-testid={`admin-api-key-${key.name}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Ltr className="font-medium text-fg">{key.name}</Ltr>
                  <StatusBadge status={key.status} />
                  <Ltr className="font-mono text-xs text-subtle">
                    {key.keyPrefix}…
                  </Ltr>
                </div>
                {key.description && (
                  <p className="text-sm text-fg">{key.description}</p>
                )}
                <p className="text-sm text-muted">
                  {t('key.permissions')}{' '}
                  <Ltr className="font-mono text-[12.5px] text-fg">
                    {key.permissions.join(', ')}
                  </Ltr>
                </p>
                <p className="text-sm text-muted">
                  {t('key.realms')}{' '}
                  {key.allRealms ? (
                    <span className="text-[12.5px] text-fg">
                      {t('key.allRealms')}
                    </span>
                  ) : key.realms.length > 0 ? (
                    <Ltr className="font-mono text-[12.5px] text-fg">
                      {key.realms.join(', ')}
                    </Ltr>
                  ) : (
                    <span className="text-[12.5px] text-fg">
                      {t('key.noRealmsLeft')}
                    </span>
                  )}
                </p>
                {key.allowedIps.length > 0 && (
                  <p className="text-sm text-muted">
                    {t('key.addresses')}{' '}
                    <Ltr className="font-mono text-[12.5px] text-fg">
                      {key.allowedIps.join(', ')}
                    </Ltr>
                  </p>
                )}
                <p className="text-xs text-subtle">
                  {[
                    t('key.expires', { date: formatDate(key.expiresAt) }),
                    t('key.lastUsed', { date: formatDate(key.lastUsedAt) }),
                    t('key.created', {
                      date: formatDate(key.createdAt),
                      user: key.createdBy,
                    }),
                    ...(key.revokedAt
                      ? [t('key.revoked', { date: formatDate(key.revokedAt) })]
                      : []),
                    ...(key.rotatedAt
                      ? [t('key.rotated', { date: formatDate(key.rotatedAt) })]
                      : []),
                  ].join(' · ')}
                </p>
                {key.previousKeyValidUntil && (
                  <p className="text-xs text-warning-fg">
                    {t('key.previousValidUntil', {
                      date: formatDate(key.previousKeyValidUntil),
                    })}
                  </p>
                )}
              </div>
              {key.status !== 'revoked' && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setOpen({ id: key.id, mode: 'edit' })}
                  >
                    {t('common:actions.edit')}
                  </Button>
                  {key.status === 'active' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setOpen({ id: key.id, mode: 'rotate' })}
                    >
                      {t('rotate.button')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => setRevoking(key)}
                  >
                    {t('revoke.button')}
                  </Button>
                </div>
              )}
            </div>
            {open?.id === key.id && open.mode === 'edit' && (
              <EditKeyForm apiKey={key} onDone={() => setOpen(null)} />
            )}
            {open?.id === key.id && open.mode === 'rotate' && (
              <RotateKeyForm
                apiKey={key}
                onRotated={(name, value) => {
                  setCopied(false);
                  setCreated({ name, key: value, rotated: true });
                }}
                onDone={() => setOpen(null)}
              />
            )}
          </Card>
        ))}
        {keys.data?.length === 0 && (
          <p className="text-sm text-subtle">{t('empty')}</p>
        )}
      </div>

      <ConfirmDialog
        isOpen={revoking !== null}
        title={t('revoke.title', { name: revoking?.name ?? '' })}
        message={t('revoke.message')}
        confirmText={t('revoke.button')}
        confirmDisabled={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
