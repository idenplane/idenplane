import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import {
  bulkRegisterDevices,
  type BulkRegistrationDto,
  type CertificateAlgorithm,
} from '../../api/nhi';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Alert, Button, Input } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useFormat, useT } from '../../i18n';
import { CertificateOptions, IssuedCertificate } from './DeviceCertificate';
import { toList } from './listFields';
import { useFormFailure } from './useFormFailure';

export default function NhiBulkRegistration({
  realm,
  onClose,
}: {
  realm: string;
  onClose: () => void;
}) {
  const { t } = useT('nhi');
  const format = useFormat();
  const client = useQueryClient();
  const [generate, setGenerate] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [batch, setBatch] = useState<BulkRegistrationDto | null>(null);
  const register = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (dto: BulkRegistrationDto) => bulkRegisterDevices(realm, dto),
    onSettled: () => {
      // A device can be created even if certificate generation then failed.
      client.invalidateQueries({ queryKey: ['nhi-identities', realm] });
    },
  });
  const failure = useFormFailure(
    batch ? null : register.error,
    t('bulk.failed'),
  );
  const registering = useIsMutating({
    mutationKey: ['nhi-register-certificate', realm],
  });
  const report = register.data;

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (register.isPending || batch) return;
    const data = new FormData(event.currentTarget);
    const names = String(data.get('devices'))
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean);
    if (
      !names.length ||
      names.length > 1000 ||
      names.some((name) => [...name].length < 2) ||
      new Set(names).size !== names.length
    ) {
      setInvalid(true);
      event.currentTarget.querySelector('textarea')?.focus();
      return;
    }
    const tags = toList(String(data.get('tags')));
    const permissionScopes = toList(String(data.get('permissionScopes')));
    setInvalid(false);
    setBatch({
      devices: names.map((name) => ({
        name,
        ...(tags.length && { tags }),
        ...(permissionScopes.length && { permissionScopes }),
        ...(generate && {
          generateCertificate: true,
          certificateKeyAlgorithm: data.get(
            'keyAlgorithm',
          ) as CertificateAlgorithm,
          certificateValidityDays: Number(data.get('validityDays')),
        }),
      })),
    });
  }

  return (
    <section className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-fg">{t('bulk.title')}</h2>
      {report ? (
        <>
          <Alert
            variant={
              report.failed
                ? report.successful
                  ? 'warning'
                  : 'danger'
                : 'success'
            }
            role="status"
          >
            {t('bulk.summary', {
              total: format.number(report.total),
              successful: format.number(report.successful),
              failed: format.number(report.failed),
            })}
          </Alert>
          {report.results.some((item) => item.privateKeyPem) && (
            <p className="text-sm text-warning-fg">{t('bulk.saveKeys')}</p>
          )}
          <ul className="divide-y divide-line">
            {report.results.map((item, index) => (
              <li key={index} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <bdi className="font-medium text-fg">{item.name}</bdi>
                  {item.success ? (
                    <span className="text-success-fg">
                      {t('bulk.registered')}
                    </span>
                  ) : (
                    <span className="text-danger-fg">
                      {item.error === 'NHI identity already exists'
                        ? t('bulk.exists')
                        : item.error || t('bulk.failed')}
                    </span>
                  )}
                  {item.id && (
                    <Link
                      className="text-accent underline"
                      target={generate ? '_blank' : undefined}
                      rel="noopener noreferrer"
                      to={`/console/realms/${realm}/nhi/${item.id}`}
                    >
                      {t('bulk.open')}
                    </Link>
                  )}
                </div>
                {item.success && item.certificatePem && item.privateKeyPem && (
                  <details>
                    <summary className="cursor-pointer text-accent">
                      {t('bulk.showCertificate')}
                    </summary>
                    <IssuedCertificate
                      realm={realm}
                      identityId={item.id}
                      name={item.name}
                      certificatePem={item.certificatePem}
                      privateKeyPem={item.privateKeyPem}
                      info={item.certificateInfo}
                    />
                  </details>
                )}
              </li>
            ))}
          </ul>
          <Button
            variant="secondary"
            disabled={registering > 0}
            onClick={() => {
              register.reset();
              onClose();
            }}
          >
            {t('common:actions.dismiss')}
          </Button>
        </>
      ) : (
        <form id={failure.id} onSubmit={review} className="space-y-4">
          <p className="text-sm text-muted">{t('bulk.hint')}</p>
          <fieldset disabled={register.isPending} className="space-y-3">
            <label className="block text-sm font-medium text-fg">
              {t('bulk.names')}
              <textarea
                name="devices"
                required
                rows={5}
                dir="auto"
                autoFocus
                className="mt-1 w-full rounded-lg border border-line-strong bg-surface p-3 font-mono text-sm text-fg"
                onChange={() => setInvalid(false)}
                {...(invalid
                  ? { 'aria-invalid': true, 'aria-describedby': 'bulk-invalid' }
                  : failure.field('devices'))}
              />
            </label>
            {invalid && <Alert id="bulk-invalid">{t('bulk.invalid')}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                name="permissionScopes"
                label={t('create.permissionScopes')}
                hint={t('create.commaSeparated')}
                dir="ltr"
              />
              <Input
                name="tags"
                label={t('create.tags')}
                hint={t('create.commaSeparated')}
                dir="ltr"
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={generate}
                onChange={(event) => setGenerate(event.target.checked)}
              />
              {t('bulk.generate')}
            </label>
            {generate && <CertificateOptions field={failure.field} />}
          </fieldset>
          {failure.alert}
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="secondary"
              onClick={onClose}
              disabled={register.isPending}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" loading={register.isPending}>
              {t('bulk.submit')}
            </Button>
          </div>
        </form>
      )}
      {batch && (
        <ConfirmDialog
          isOpen
          title={t('bulk.title')}
          message={t('bulk.confirm', {
            total: format.number(batch.devices.length),
          })}
          onConfirm={() => register.mutateAsync(batch)}
          onClose={() => setBatch(null)}
        />
      )}
    </section>
  );
}
