import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import { getSigningKeys, retireSigningKey, rotateSigningKey, type SigningKey } from '../../api/realms';
import ConfirmDialog from '../ConfirmDialog';
import { SuperAdminOnly } from '../PermissionGate';
import { Alert, Badge, Button } from '../ui';
import SigningKeyRotationSettings from './SigningKeyRotationSettings';

type Props = { realm: Realm };

function errorMessage(err: unknown): string {
  const e = err as { response?: { data?: { message?: string | string[] } }; message?: string };
  const m = e?.response?.data?.message ?? e?.message ?? 'Request failed';
  return Array.isArray(m) ? m.join(', ') : m;
}

function keyStatus(k: SigningKey) {
  if (k.status === 'next') {
    return (
      <Badge variant="info">
        Next, signs from {k.activatesAt ? new Date(k.activatesAt).toLocaleString() : 'soon'}
      </Badge>
    );
  }
  if (k.current) return <Badge variant="success">Current</Badge>;
  return (
    <Badge variant="neutral">
      {k.retiresAt
        ? `Previous, accepted until ${new Date(k.retiresAt).toLocaleString()}`
        : 'Previous, still accepted'}
    </Badge>
  );
}

/**
 * The realm's signing keys: the one that signs new tokens and SAML
 * responses, the previous ones a rotation left published (they keep
 * verifying what they signed until retired), and the next one the rotation
 * schedule published ahead of time. Super-admins rotate and retire.
 */
export default function SigningKeysPanel({ realm }: Props) {
  const queryClient = useQueryClient();
  const queryKey = ['realm-signing-keys', realm.name];
  const { data: keys, isLoading, error } = useQuery({ queryKey, queryFn: () => getSigningKeys(realm.name) });

  const [confirmRotate, setConfirmRotate] = useState(false);
  const [retirePrevious, setRetirePrevious] = useState(false);
  const [toRetire, setToRetire] = useState<SigningKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rotate = useMutation({
    mutationFn: () => rotateSigningKey(realm.name, { retirePrevious }),
    onSuccess: (r) => {
      queryClient.setQueryData(queryKey, r.keys);
      setNotice(
        r.retired.length
          ? `New signing key ${r.current}. ${r.retired.length} previous key(s) retired: every earlier token stopped working.`
          : `New signing key ${r.current}. The previous key stays published until you retire it.`,
      );
      setConfirmRotate(false);
      setRetirePrevious(false);
    },
  });

  const retire = useMutation({
    mutationFn: (kid: string) => retireSigningKey(realm.name, kid),
    onSuccess: (r) => {
      queryClient.setQueryData(queryKey, r.keys);
      setNotice(`Key ${r.retired} retired. Tokens it signed no longer work.`);
      setToRetire(null);
    },
  });

  return (
    <div className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-fg">Signing keys</h2>
          <p className="mt-1 text-sm text-subtle">
            Tokens, ID tokens and SAML responses are signed with the current key. After a rotation the previous key stays
            published in the realm&apos;s JWKS and SAML metadata, so what it signed keeps working until you retire it. Wait at
            least as long as the longest token lifetime before retiring it.
          </p>
        </div>
        <SuperAdminOnly>
          <Button onClick={() => setConfirmRotate(true)} disabled={rotate.isPending}>
            Rotate key
          </Button>
        </SuperAdminOnly>
      </div>

      {notice && <Alert variant="success">{notice}</Alert>}
      {(rotate.error || retire.error) && <Alert variant="danger">{errorMessage(rotate.error ?? retire.error)}</Alert>}
      {error && <Alert variant="danger">Signing keys could not be loaded: {errorMessage(error)}</Alert>}
      {isLoading && <div className="text-sm text-subtle">Loading keys...</div>}

      {keys && (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-subtle">
              <th className="py-2 font-medium">Key ID (kid)</th>
              <th className="py-2 font-medium">Algorithm</th>
              <th className="py-2 font-medium">Created</th>
              <th className="py-2 font-medium">Status</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.kid} className="border-b border-line last:border-0">
                <td className="py-2 font-mono text-xs text-fg">{k.kid}</td>
                <td className="py-2 text-muted">{k.algorithm}</td>
                <td className="py-2 text-muted">{new Date(k.createdAt).toLocaleString()}</td>
                <td className="py-2">{keyStatus(k)}</td>
                <td className="py-2 text-right">
                  {!k.current && (
                    <SuperAdminOnly>
                      <Button variant="danger" size="sm" onClick={() => setToRetire(k)} disabled={retire.isPending}>
                        Retire
                      </Button>
                    </SuperAdminOnly>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <SigningKeyRotationSettings realm={realm} />

      <ConfirmDialog
        isOpen={confirmRotate}
        title="Rotate the signing key"
        confirmText={retirePrevious ? 'Rotate and sign everyone out' : 'Rotate'}
        confirmDisabled={rotate.isPending}
        onConfirm={() => rotate.mutate()}
        onCancel={() => {
          setConfirmRotate(false);
          setRetirePrevious(false);
        }}
        message={
          <div className="space-y-3">
            <p>A new key signs everything from now on. Tokens already issued keep working while the previous key is published.</p>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={retirePrevious}
                onChange={(e) => setRetirePrevious(e.target.checked)}
                aria-label="Also retire the previous keys now"
              />
              <span>
                Also retire the previous keys now. Use this if a key leaked: every token issued before stops working and
                everyone signs in again.
              </span>
            </label>
          </div>
        }
      />

      <ConfirmDialog
        isOpen={toRetire !== null}
        title="Retire this key"
        confirmText="Retire"
        confirmDisabled={retire.isPending}
        onConfirm={() => toRetire && retire.mutate(toRetire.kid)}
        onCancel={() => setToRetire(null)}
        message={
          <p>
            Key <span className="font-mono">{toRetire?.kid}</span> leaves the JWKS and SAML metadata, and every token it signed
            stops working at once. This cannot be undone.
          </p>
        }
      />
    </div>
  );
}
