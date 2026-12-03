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
import { Alert, Badge, Button, Card, Input } from '../../components/ui';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { withStepUp } from '../../utils/stepUp';

const MASTER = 'master';

type Levels = Partial<Record<PermissionResource, PermissionLevel>>;

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : 'never';
}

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
  { seconds: 0, label: 'Stops at once' },
  { seconds: 300, label: '5 minutes' },
  { seconds: 3600, label: '1 hour' },
  { seconds: 86_400, label: '24 hours' },
] as const;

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
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
        />
        <Input
          label="Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={500}
        />
        <Input
          label="Allowed addresses"
          value={ips}
          onChange={(e) => setIps(e.target.value)}
          placeholder="203.0.113.0/24, 2001:db8::/32"
          hint="Comma-separated addresses or CIDR blocks. Empty: anywhere."
        />
        <Input
          label="Expires"
          type="date"
          value={expires}
          onChange={(e) => setExpires(e.target.value)}
          max={dateInput(apiKey.expiresAt) || undefined}
          hint="Only an earlier day: an expiry is never extended or removed."
        />
      </div>
      <p className="text-xs text-subtle">
        The permissions and realms of a key do not change: create a new key for
        other access.
      </p>
      {save.isError && (
        <Alert>{getErrorMessage(save.error, 'Could not save the key')}</Alert>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!name.trim() || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          Cancel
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
      <p className="text-sm text-muted">
        A new secret replaces the current one; the key keeps its permissions,
        realms and expiry. Update every client that uses it.
      </p>
      <label className="flex items-center gap-2 text-sm text-fg">
        The current secret
        <select
          aria-label="Old secret works"
          value={grace}
          onChange={(e) => setGrace(Number(e.target.value))}
          className="rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
        >
          {GRACE_OPTIONS.map((o) => (
            <option key={o.seconds} value={o.seconds}>
              {o.seconds === 0 ? o.label : `keeps working for ${o.label}`}
            </option>
          ))}
        </select>
      </label>
      {rotate.isError && (
        <Alert>
          {getErrorMessage(rotate.error, 'Could not rotate the key')}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() => rotate.mutate()}
          disabled={rotate.isPending}
        >
          {rotate.isPending ? 'Rotating…' : 'Rotate secret'}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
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
        <h2 className="text-sm font-semibold text-fg">Create a key</h2>
        <Input
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="mcp-support-agent"
          maxLength={100}
        />
        <Input
          label="Description (optional)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What the key is for"
          maxLength={500}
        />

        <fieldset>
          <legend className="mb-2 flex flex-wrap items-center gap-2 text-[12.5px] font-medium text-fg">
            Permissions
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setLevels({ ...READ_ONLY_PRESET })}
            >
              Read-only preset
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setLevels({})}
            >
              Clear
            </Button>
          </legend>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {PERMISSION_RESOURCES.map((r) => (
              <label
                key={r.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span>
                  <span className="text-fg">{r.label}</span>
                  {r.hint && (
                    <span className="block text-xs text-subtle">{r.hint}</span>
                  )}
                </span>
                <select
                  aria-label={`${r.label} permission`}
                  value={levels[r.id] ?? 'none'}
                  onChange={(e) =>
                    setLevels((prev) => ({
                      ...prev,
                      [r.id]: e.target.value as PermissionLevel,
                    }))
                  }
                  className="rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
                >
                  <option value="none">none</option>
                  <option value="read">read</option>
                  <option value="write">read and write</option>
                </select>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-[12.5px] font-medium text-fg">
            Realms
          </legend>
          <label className="mb-2 flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={allRealms}
              onChange={(e) => setAllRealms(e.target.checked)}
            />
            All realms, the master realm and server-wide routes included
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
                  {realm}
                </label>
              ))}
              {realmNames.length === 0 && (
                <p className="text-sm text-subtle">
                  There are no realms besides master.
                </p>
              )}
            </div>
          )}
        </fieldset>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Input
            label="Expires (optional)"
            type="date"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            hint="The key stops working at the end of this day."
          />
          <Input
            label="Allowed addresses (optional)"
            value={ips}
            onChange={(e) => setIps(e.target.value)}
            placeholder="203.0.113.0/24, 2001:db8::/32"
            hint="Comma-separated addresses or CIDR blocks. Empty: anywhere."
          />
        </div>

        {create.isError && (
          <Alert>
            {getErrorMessage(create.error, 'Could not create the key')}
          </Alert>
        )}
        <Button type="submit" disabled={!ready || create.isPending}>
          {create.isPending ? 'Creating…' : 'Create key'}
        </Button>
      </form>
    </Card>
  );
}

function statusBadge(status: AdminApiKey['status']) {
  if (status === 'active')
    return (
      <Badge variant="success" size="sm">
        active
      </Badge>
    );
  if (status === 'expired')
    return (
      <Badge variant="warning" size="sm">
        expired
      </Badge>
    );
  return (
    <Badge variant="danger" size="sm">
      revoked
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
        <h1 className="text-xl font-semibold text-fg">Admin API Keys</h1>
        <p className="mt-1 text-sm text-muted">
          Keys for the admin API, each limited to some permissions and realms,
          for automation and AI agents (the Idenplane MCP server). A write
          permission includes the read. Only a hash of each key is stored; the
          key is shown once. The <code>ADMIN_API_KEY</code> of the server is not
          listed here and keeps full access.
        </p>
      </div>

      {created && (
        <Alert
          variant="success"
          title={`Key "${created.name}" ${created.rotated ? 'rotated' : 'created'}`}
        >
          <p>Copy it now: it is not shown again.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code
              data-testid="created-admin-api-key"
              className="break-all rounded bg-sunken px-2 py-1 font-mono text-[12.5px]"
            >
              {created.key}
            </code>
            <Button size="sm" variant="secondary" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>
              Done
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
        <Alert>{getErrorMessage(keys.error, 'Could not load the keys')}</Alert>
      )}
      {revoke.isError && (
        <Alert>
          {getErrorMessage(revoke.error, 'Could not revoke the key')}
        </Alert>
      )}
      {keys.isLoading && <p className="text-sm text-subtle">Loading…</p>}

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
                  <span className="font-medium text-fg">{key.name}</span>
                  {statusBadge(key.status)}
                  <span className="font-mono text-xs text-subtle">
                    {key.keyPrefix}…
                  </span>
                </div>
                {key.description && (
                  <p className="text-sm text-fg">{key.description}</p>
                )}
                <p className="text-sm text-muted">
                  Permissions:{' '}
                  <span className="font-mono text-[12.5px] text-fg">
                    {key.permissions.join(', ')}
                  </span>
                </p>
                <p className="text-sm text-muted">
                  Realms:{' '}
                  <span className="font-mono text-[12.5px] text-fg">
                    {key.allRealms
                      ? 'all realms'
                      : key.realms.join(', ') || 'none left'}
                  </span>
                </p>
                {key.allowedIps.length > 0 && (
                  <p className="text-sm text-muted">
                    Addresses:{' '}
                    <span className="font-mono text-[12.5px] text-fg">
                      {key.allowedIps.join(', ')}
                    </span>
                  </p>
                )}
                <p className="text-xs text-subtle">
                  Expires {formatDate(key.expiresAt)} · last used{' '}
                  {formatDate(key.lastUsedAt)} · created{' '}
                  {formatDate(key.createdAt)} by {key.createdBy}
                  {key.revokedAt && ` · revoked ${formatDate(key.revokedAt)}`}
                  {key.rotatedAt && ` · rotated ${formatDate(key.rotatedAt)}`}
                </p>
                {key.previousKeyValidUntil && (
                  <p className="text-xs text-warning-fg">
                    The secret before the last rotation works until{' '}
                    {formatDate(key.previousKeyValidUntil)}.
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
                    Edit
                  </Button>
                  {key.status === 'active' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setOpen({ id: key.id, mode: 'rotate' })}
                    >
                      Rotate
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => setRevoking(key)}
                  >
                    Revoke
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
          <p className="text-sm text-subtle">No admin API keys yet.</p>
        )}
      </div>

      <ConfirmDialog
        isOpen={revoking !== null}
        title={`Revoke ${revoking?.name ?? ''}?`}
        message="The key stops working at once, for every request. This cannot be undone. It is recorded as an admin event."
        confirmText="Revoke"
        confirmDisabled={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
