import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  addCertificate,
  type CertificateInput,
  type CertificateScope,
} from '../../api/mtls';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Alert, Button, Input, Ltr } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useT, type TranslationKey } from '../../i18n';
import { ConfirmationReason } from './ConfirmationReason';
import { useFormFailure } from './useFormFailure';

const maxBytes = 64 * 1024;
const pemBlock =
  /^-----BEGIN CERTIFICATE-----([a-zA-Z0-9+/=\s]+)-----END CERTIFICATE-----$/;
type Mode = 'pem' | 'fingerprint' | 'issuer';

function pemProblem(text: string): TranslationKey<'mtls'> | undefined {
  if (new TextEncoder().encode(text).length > maxBytes) return 'pemTooLarge';
  if (/PRIVATE KEY/i.test(text)) return 'privateKey';
  if (!pemBlock.test(text.trim())) return 'singlePem';
}

function PemReview({ pem }: { pem: string }) {
  const { t } = useT('mtls');
  const [fingerprint, setFingerprint] = useState<string>();
  useEffect(() => {
    // A preview for comparison only. The server parses and validates the certificate.
    async function preview() {
      const body = pemBlock.exec(pem)?.[1];
      if (!body || !crypto.subtle) return;
      const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
      const digest = await crypto.subtle.digest('SHA-256', der);
      return btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '');
    }
    void preview().then(setFingerprint, () => setFingerprint(undefined));
  }, [pem]);
  return (
    <>
      {fingerprint && (
        <span className="mb-2 block text-xs">
          {t('fingerprint')} <Ltr className="font-mono">{fingerprint}</Ltr>
        </span>
      )}
      <code
        dir="ltr"
        className="block max-h-32 overflow-auto whitespace-pre-wrap rounded bg-sunken p-2 text-start text-xs"
      >
        {pem}
      </code>
    </>
  );
}

export default function CertificateForm({
  scope,
  onClose,
}: {
  scope: CertificateScope;
  onClose: () => void;
}) {
  const { t, rich } = useT('mtls');
  const { kind } = scope;
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<Mode>('pem');
  const [pem, setPem] = useState('');
  const [pasteError, setPasteError] = useState<TranslationKey<'mtls'>>();
  const [review, setReview] = useState<CertificateInput | null>(null);
  const file = useActionMutation({
    feedback: 'local',
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (selected: File) => {
      if (selected.size > maxBytes) throw new Error(t('pemTooLarge'));
      const text = await selected.text().catch(() => {
        throw new Error(t('fileFailed'));
      });
      const problem = pemProblem(text);
      if (problem) throw new Error(t(problem));
      return text;
    },
    onSuccess: (text) => setPem(text),
  });
  const save = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (input: CertificateInput) => addCertificate(scope, input),
    onSuccess: () => {
      notify('success', ['mtls', `${kind}.added`]);
      queryClient.invalidateQueries({ queryKey: ['mtls', scope], exact: true });
      onClose();
    },
  });
  const { formRef, failure, errors } = useFormFailure(save.error, !!review);
  const problem = mode === 'pem' ? pasteError : undefined;
  const pemError = problem ? t(problem) : errors.certificatePem?.join(' ');
  const busy = save.isPending || file.isPending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || review || problem || (mode === 'pem' && !pem)) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    const reason = value('reason');
    const input =
      mode === 'fingerprint'
        ? { x5tS256: value('x5tS256') }
        : mode === 'issuer'
          ? { issuerDn: value('issuerDn'), serialNumber: value('serialNumber') }
          : { certificatePem: pem.trim() };
    save.reset();
    setReview(reason ? { ...input, reason } : input);
  }

  return (
    <>
      <form
        ref={formRef}
        className="mt-4 rounded-lg border border-line bg-sunken p-4"
        aria-label={t(`${kind}.add`)}
        onSubmit={submit}
        onChange={() => {
          if (save.isError) save.reset();
        }}
      >
        <fieldset disabled={busy || !!review} className="space-y-4">
          {kind === 'revoked' && (
            <label className="block text-sm font-medium text-fg">
              {t('identify')}
              <select
                className="mt-1 block w-full rounded-md border border-line-strong bg-surface p-2"
                value={mode}
                onChange={(e) => setMode(e.target.value as Mode)}
              >
                <option value="pem">{t('pem')}</option>
                <option value="fingerprint">{t('fingerprint')}</option>
                <option value="issuer">{t('issuerAndSerial')}</option>
              </select>
            </label>
          )}
          {mode === 'pem' && (
            <div className="space-y-2">
              <label className="block text-sm font-medium text-fg" htmlFor={id}>
                {t('pem')}
              </label>
              <p className="text-xs text-muted" id={`${id}-hint`}>
                {t('pemHint')}
              </p>
              <textarea
                id={id}
                name="certificatePem"
                dir="ltr"
                spellCheck={false}
                required
                rows={5}
                value={pem}
                onChange={(event) => {
                  file.reset();
                  const text = event.target.value;
                  const issue = text ? pemProblem(text) : undefined;
                  setPasteError(issue);
                  setPem(
                    issue === 'privateKey' || issue === 'pemTooLarge'
                      ? ''
                      : text,
                  );
                }}
                aria-invalid={!!pemError}
                aria-describedby={pemError ? `${id}-error` : `${id}-hint`}
                className="w-full rounded-md border border-line-strong bg-surface p-3 font-mono text-xs text-fg focus:border-accent"
              />
              {pemError && (
                <p
                  role={problem ? 'alert' : undefined}
                  id={`${id}-error`}
                  className="text-sm text-danger-fg"
                >
                  {pemError}
                </p>
              )}
              <input
                ref={fileInput}
                hidden
                type="file"
                accept=".pem,.crt,.cer,application/x-pem-file,application/pkix-cert"
                aria-label={t('file')}
                onChange={(event) => {
                  const selected = event.target.files?.[0];
                  if (!selected) return;
                  event.target.value = '';
                  setPasteError(undefined);
                  setPem('');
                  file.mutate(selected);
                }}
              />
              <Button
                size="sm"
                variant="secondary"
                loading={file.isPending}
                loadingLabel={t('fileReading')}
                onClick={() => fileInput.current?.click()}
              >
                {t('file')}
              </Button>
              {file.isSuccess && (
                <p role="status" className="text-sm text-success-fg">
                  {t('fileReady')}
                </p>
              )}
              {file.isError && <Alert>{file.error.message}</Alert>}
            </div>
          )}
          {mode === 'fingerprint' && (
            <Input
              name="x5tS256"
              label={t('fingerprint')}
              hint={t('fingerprintHint')}
              error={errors.x5tS256?.join(' ')}
              required
              dir="ltr"
              pattern="[A-Za-z0-9_\-]{43}"
              title={t('fingerprintHint')}
            />
          )}
          {mode === 'issuer' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                name="issuerDn"
                label={t('issuerDn')}
                dir="ltr"
                required
                maxLength={4096}
                pattern=".*\S.*"
                error={errors.issuerDn?.join(' ')}
              />
              <Input
                name="serialNumber"
                label={t('serial')}
                hint={t('serialHint')}
                title={t('serialHint')}
                dir="ltr"
                required
                maxLength={200}
                pattern="[0-9a-fA-F:\s]*[0-9a-fA-F][0-9a-fA-F:\s]*"
                error={errors.serialNumber?.join(' ')}
              />
            </div>
          )}
          {kind === 'revoked' && (
            <Input
              name="reason"
              dir="auto"
              label={t('optionalReason')}
              maxLength={500}
              error={errors.reason?.join(' ')}
            />
          )}
          {failure && !review && <Alert>{failure.message}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" disabled={!!problem} loading={save.isPending}>
              {t(`${kind}.review`)}
            </Button>
          </div>
        </fieldset>
      </form>
      {review && (
        <ConfirmDialog
          open
          title={t(`${kind}.add`)}
          message={
            <>
              {rich(`${kind}.addWarning`, {
                realm: <Ltr>{scope.realm}</Ltr>,
                client: kind === 'client' && (
                  <Ltr className="break-all">{scope.clientName}</Ltr>
                ),
              })}
              <span className="mt-3 block max-h-44 overflow-auto break-all">
                {'certificatePem' in review ? (
                  <PemReview pem={review.certificatePem} />
                ) : 'x5tS256' in review ? (
                  <Ltr className="font-mono">{review.x5tS256}</Ltr>
                ) : (
                  <>
                    <Ltr>{review.issuerDn}</Ltr> · {t('serial')}{' '}
                    <Ltr>{review.serialNumber}</Ltr>
                  </>
                )}
              </span>
              <ConfirmationReason error={save.error} />
            </>
          }
          confirmText={t(`${kind}.add`)}
          onConfirm={() => save.mutateAsync(review)}
          onClose={() => setReview(null)}
        />
      )}
    </>
  );
}
