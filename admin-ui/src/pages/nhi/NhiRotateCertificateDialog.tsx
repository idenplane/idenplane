import { useState } from 'react';
import { Button } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFailure } from './useFormFailure';
import { rotateNhiCredential } from '../../api/nhi';
import type { NhiCredential } from '../../types';
import { useT } from '../../i18n';

interface Props {
  realmName: string;
  identityId: string;
  credential: NhiCredential;
  onClose: () => void;
  onRotated: () => void;
}

/**
 * Rotation with overlap for a certificate credential: the new certificate
 * (SELF_SIGNED) or rule (PKI) takes over, and the old one keeps working for
 * the overlap so the device can switch without downtime.
 */
export default function NhiRotateCertificateDialog({
  realmName,
  identityId,
  credential,
  onClose,
  onRotated,
}: Props) {
  const { t } = useT('nhi');
  const selfSigned = credential.tlsAuthMode === 'SELF_SIGNED';
  const [certificatePem, setCertificatePem] = useState('');
  // Empty: the policy's overlap, else 24 hours.
  const [overlapHours, setOverlapHours] = useState('');

  const notify = useNotify();
  const mutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () =>
      rotateNhiCredential(realmName, identityId, credential.id, {
        ...(selfSigned ? { certificatePem } : {}),
        ...(overlapHours !== ''
          ? { overlapSeconds: Math.round(Number(overlapHours) * 3600) }
          : {}),
      }),
    onSuccess: () => {
      notify('success', ['nhi', 'rotate.success']);
      onRotated();
      onClose();
    },
  });

  const failure = useFormFailure(mutation.error, t('rotate.failed'));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="fixed inset-0 bg-black/50"
        onClick={() => {
          if (!mutation.isPending) onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rotate-cert-title"
        className="relative z-10 w-full max-w-lg rounded-lg bg-surface p-6 shadow-xl"
      >
        <h3 id="rotate-cert-title" className="text-lg font-semibold text-fg">
          {t('rotate.title', { name: credential.name })}
        </h3>
        <form
          id={failure.id}
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
          className="mt-4 space-y-4"
        >
          {selfSigned ? (
            <div>
              <label
                htmlFor="field-rotate-pem"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('rotate.newCertificate')}
              </label>
              <textarea
                id="field-rotate-pem"
                disabled={mutation.isPending}
                {...failure.field('certificatePem')}
                value={certificatePem}
                onChange={(e) => setCertificatePem(e.target.value)}
                required
                rows={6}
                dir="ltr"
                translate="no"
                placeholder="-----BEGIN CERTIFICATE-----"
                className="w-full rounded-md border border-line-strong px-3 py-2 font-mono text-xs shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              <p className="mt-1 text-xs text-subtle">
                {t('certificateOnlyHint')}
              </p>
            </div>
          ) : (
            <p className="text-sm text-subtle">{t('rotate.keepsRule')}</p>
          )}
          <div>
            <label
              htmlFor="field-rotate-overlap"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('rotate.overlap')}
            </label>
            <input
              id="field-rotate-overlap"
              disabled={mutation.isPending}
              {...failure.field('overlapSeconds')}
              type="number"
              min={0}
              max={720}
              step="any"
              value={overlapHours}
              onChange={(e) => setOverlapHours(e.target.value)}
              placeholder={t('rotate.overlapPlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('rotate.overlapHint')}
            </p>
          </div>
          {failure.alert}
          <div className="flex justify-end gap-3">
            <Button
              variant="secondary"
              disabled={mutation.isPending}
              onClick={onClose}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button
              type="submit"
              loading={mutation.isPending}
              loadingLabel={t('rotate.rotating')}
            >
              {t('rotate.submit')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
