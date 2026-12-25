import { useState } from 'react';
import { useActionMutation } from '../../hooks/useActionMutation';
import ConfirmationReason from './ConfirmationReason';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SIGNING_ALGORITHMS,
  type Realm,
  type SigningAlgorithm,
} from '../../types';
import {
  getSigningKeys,
  retireSigningKey,
  rotateSigningKey,
  type SigningKey,
} from '../../api/realms';
import ConfirmDialog from '../ConfirmDialog';
import { SuperAdminOnly } from '../PermissionGate';
import { Alert, Badge, Button, QueryState, EmptyState } from '../ui';
import SigningKeyRotationSettings from './SigningKeyRotationSettings';
import {
  useT,
  useFormat,
  type Formatter,
  type TranslationKey,
  type Translator,
} from '../../i18n';

type T = Translator<'realms'>['t'];

type Props = { realm: Realm };

function keyStatus(k: SigningKey, t: T, format: Formatter) {
  if (k.status === 'next') {
    return (
      <Badge variant="info">
        {k.activatesAt
          ? t('keys.status.next', { date: format.dateTime(k.activatesAt) })
          : t('keys.status.nextSoon')}
      </Badge>
    );
  }
  if (k.current)
    return <Badge variant="success">{t('keys.status.current')}</Badge>;
  return (
    <Badge variant="neutral">
      {k.retiresAt
        ? t('keys.status.previousUntil', { date: format.dateTime(k.retiresAt) })
        : t('keys.status.previous')}
    </Badge>
  );
}

const ALGORITHM_LABELS: Record<SigningAlgorithm, TranslationKey<'realms'>> = {
  RS256: 'keys.algorithms.rs256',
  ES256: 'keys.algorithms.es256',
  EdDSA: 'keys.algorithms.eddsa',
  PS256: 'keys.algorithms.ps256',
  PS384: 'keys.algorithms.ps384',
  PS512: 'keys.algorithms.ps512',
};

/** Group keys by algorithm and keep the server's order within each. */
function byAlgorithm(keys: SigningKey[]): SigningKey[] {
  const rank = (alg: string) => {
    const i = (SIGNING_ALGORITHMS as readonly string[]).indexOf(alg);
    return i === -1 ? SIGNING_ALGORITHMS.length : i;
  };
  return keys
    .map((k, i) => ({ k, i }))
    .sort((a, b) => rank(a.k.algorithm) - rank(b.k.algorithm) || a.i - b.i)
    .map(({ k }) => k);
}

/**
 * A key may be retired once it no longer signs. The current key of ES256 or
 * EdDSA may be too, which removes the algorithm (the server refuses while the
 * realm default or a client uses it); RS256 always keeps one, for SAML.
 */
function canRetire(k: SigningKey): boolean {
  return !k.current || k.algorithm !== 'RS256';
}

/**
 * The realm's signing keys: the one that signs new tokens and SAML
 * responses, the previous ones a rotation left published (they keep
 * verifying what they signed until retired), and the next one the rotation
 * schedule published ahead of time. Each algorithm (RS256, ES256, EdDSA)
 * has its own current key. Super-admins add, rotate and retire keys.
 */
export default function SigningKeysPanel({ realm }: Props) {
  const { t, rich } = useT('realms');
  const format = useFormat();
  const queryClient = useQueryClient();
  const queryKey = ['realm-signing-keys', realm.name];
  const query = useQuery({
    queryKey,
    queryFn: () => getSigningKeys(realm.name),
    meta: { feedback: 'local' },
  });
  const keys = query.data ?? [];

  const [confirmRotate, setConfirmRotate] = useState(false);
  const [retirePrevious, setRetirePrevious] = useState(false);
  const [algorithm, setAlgorithm] = useState<SigningAlgorithm>('RS256');
  const [toRetire, setToRetire] = useState<SigningKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rotate = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      rotateSigningKey(realm.name, { retirePrevious, algorithm }),
    onSuccess: (r) => {
      queryClient.setQueryData(queryKey, r.keys);
      queryClient.invalidateQueries({
        queryKey: ['realm-signing-key-rotation', realm.name],
      });
      setNotice(
        r.retired.length
          ? t('keys.rotatedRetired', {
              algorithm,
              kid: r.current,
              count: r.retired.length,
            })
          : t('keys.rotated', { algorithm, kid: r.current }),
      );
    },
  });

  const retire = useActionMutation({
    feedback: 'local',
    mutationFn: (kid: string) => retireSigningKey(realm.name, kid),
    onSuccess: (r) => {
      queryClient.setQueryData(queryKey, r.keys);
      queryClient.invalidateQueries({
        queryKey: ['realm-signing-key-rotation', realm.name],
      });
      setNotice(t('keys.retired', { kid: r.retired }));
    },
  });

  return (
    <div className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-fg">{t('keys.title')}</h2>
          <p className="mt-1 text-sm text-subtle">
            {t('keys.description', {
              algorithm: realm.defaultSigningAlg ?? 'RS256',
            })}
          </p>
        </div>
        <SuperAdminOnly>
          <Button
            onClick={() => {
              setNotice(null);
              setConfirmRotate(true);
            }}
            loading={rotate.isPending}
            disabled={retire.isPending}
          >
            {t('keys.rotateOrAdd')}
          </Button>
        </SuperAdminOnly>
      </div>

      {notice && (
        <Alert variant="success" role="status">
          {notice}
        </Alert>
      )}
      <QueryState
        query={query}
        loading={t('keys.loading')}
        failed={t('keys.loadFailed')}
        empty={!keys.length && <EmptyState title={t('keys.empty')} />}
      >
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-start text-subtle">
              <th className="py-2 font-medium">{t('keys.columns.kid')}</th>
              <th className="py-2 font-medium">
                {t('keys.columns.algorithm')}
              </th>
              <th className="py-2 font-medium">{t('keys.columns.created')}</th>
              <th className="py-2 font-medium">{t('keys.columns.status')}</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {byAlgorithm(keys).map((k) => (
              <tr key={k.kid} className="border-b border-line last:border-0">
                <td className="py-2 font-mono text-xs text-fg">{k.kid}</td>
                <td className="py-2 text-muted">{k.algorithm}</td>
                <td className="py-2 text-muted">
                  {format.dateTime(k.createdAt)}
                </td>
                <td className="py-2">{keyStatus(k, t, format)}</td>
                <td className="py-2 text-end">
                  {canRetire(k) && (
                    <SuperAdminOnly>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setNotice(null);
                          setToRetire(k);
                        }}
                        disabled={rotate.isPending || retire.isPending}
                        loading={retire.isPending && retire.variables === k.kid}
                      >
                        {t('keys.retire')}
                      </Button>
                    </SuperAdminOnly>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </QueryState>

      <SigningKeyRotationSettings realm={realm} />

      <ConfirmDialog
        isOpen={confirmRotate}
        title={t('keys.rotateDialog.title')}
        confirmText={
          retirePrevious
            ? t('keys.rotateDialog.confirmRetire')
            : t('keys.rotateDialog.confirm')
        }
        onConfirm={() => rotate.mutateAsync()}
        onClose={() => {
          rotate.reset();
          setConfirmRotate(false);
          setRetirePrevious(false);
          setAlgorithm('RS256');
        }}
        message={
          <span className="block space-y-3">
            <span className="block">
              <label
                htmlFor="signing-key-algorithm"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('keys.rotateDialog.algorithm')}
              </label>
              <select
                id="signing-key-algorithm"
                disabled={rotate.isPending}
                value={algorithm}
                onChange={(e) =>
                  setAlgorithm(e.target.value as SigningAlgorithm)
                }
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                {SIGNING_ALGORITHMS.map((alg) => (
                  <option key={alg} value={alg}>
                    {t(ALGORITHM_LABELS[alg])}
                  </option>
                ))}
              </select>
            </span>
            <span className="block">
              {t('keys.rotateDialog.description', { algorithm })}
            </span>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={retirePrevious}
                disabled={rotate.isPending}
                onChange={(e) => setRetirePrevious(e.target.checked)}
                aria-label={t('keys.rotateDialog.retirePreviousLabel')}
              />
              <span>
                {t('keys.rotateDialog.retirePrevious', { algorithm })}
              </span>
            </label>
            <ConfirmationReason error={rotate.error} />
          </span>
        }
      />

      <ConfirmDialog
        isOpen={toRetire !== null}
        title={t('keys.retireDialog.title')}
        confirmText={t('keys.retire')}
        onConfirm={() => retire.mutateAsync(toRetire!.kid)}
        onClose={() => {
          retire.reset();
          setToRetire(null);
        }}
        message={
          <span className="block space-y-2">
            <span className="block">
              {rich('keys.retireDialog.description', {
                kid: <span className="font-mono">{toRetire?.kid}</span>,
              })}
            </span>
            {toRetire?.current && (
              <span className="block">
                {t('keys.retireDialog.current', {
                  algorithm: toRetire.algorithm,
                })}
              </span>
            )}
            <ConfirmationReason error={retire.error} />
          </span>
        }
      />
    </div>
  );
}
