import { useState } from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import {
  certificateAlgorithms,
  createNhiCredential,
  generateDeviceCertificate,
  type CertificateAlgorithm,
  type CertificateInfo,
  type GenerateCertificateDto,
} from '../../api/nhi';
import { Button, Input, Ltr } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useFormat, useT } from '../../i18n';
import CopyValue from './CopyValue';
import { toList } from './listFields';
import { useFormFailure } from './useFormFailure';

type Device = { realm: string; identityId: string; name: string };

export function CertificateOptions({
  field,
}: Pick<ReturnType<typeof useFormFailure>, 'field'>) {
  const { t } = useT('nhi');
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="flex flex-col gap-1.5 text-sm text-fg">
        {t('issue.algorithm')}
        <select
          name="keyAlgorithm"
          dir="ltr"
          className="rounded-lg border border-line-strong bg-surface px-3 py-2"
          {...field('keyAlgorithm')}
        >
          {certificateAlgorithms.map((algorithm) => (
            <option key={algorithm} value={algorithm}>
              {algorithm}
            </option>
          ))}
        </select>
      </label>
      <Input
        label={t('issue.validity')}
        name="validityDays"
        type="number"
        dir="ltr"
        defaultValue={365}
        min={1}
        max={3650}
        required
        {...field('validityDays')}
      />
    </div>
  );
}

function PemValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 space-y-2">
      <label className="block text-sm font-medium text-fg">
        {label}
        <textarea
          className="mt-2 block w-full rounded-md border border-line bg-canvas p-2 font-mono text-xs"
          readOnly
          rows={4}
          dir="ltr"
          translate="no"
          spellCheck={false}
          value={value}
        />
      </label>
      <CopyValue value={value} />
    </div>
  );
}

export function IssuedCertificate({
  realm,
  identityId,
  name,
  certificatePem,
  privateKeyPem,
  info,
}: Device & {
  certificatePem: string;
  privateKeyPem: string;
  info?: CertificateInfo;
}) {
  const { t } = useT('nhi');
  const format = useFormat();
  const client = useQueryClient();
  const register = useActionMutation({
    mutationKey: ['nhi-register-certificate', realm, identityId],
    feedback: 'local',
    gcTime: 0,
    mutationFn: ({
      name,
      allowedIpRanges,
    }: {
      name: string;
      allowedIpRanges?: string[];
    }) =>
      createNhiCredential(realm, identityId, {
        name,
        allowedIpRanges,
        credentialType: 'CERTIFICATE',
        tlsAuthMode: 'SELF_SIGNED',
        certificatePem,
      }),
    onSuccess: () => {
      client.invalidateQueries({
        queryKey: ['nhi-credentials', realm, identityId],
      });
      client.invalidateQueries({ queryKey: ['nhi-rotation-status', realm] });
    },
  });
  const failure = useFormFailure(register.error, t('credentialForm.failed'));

  return (
    <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
      <p role="status" className="text-sm font-medium text-warning-fg">
        {t('issue.issued')}
      </p>
      {info && (
        <div className="break-all text-xs text-muted">
          <p>
            {t('certificate.subject')} <Ltr>{info.subject}</Ltr>
          </p>
          <p>
            {t('certificate.fingerprint')} <Ltr>{info.fingerprint}</Ltr>
          </p>
          <p>
            {t('certificate.validUntil')} {format.dateTime(info.notAfter)}
          </p>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <PemValue
          label={t('credentialForm.certificatePem')}
          value={certificatePem}
        />
        <PemValue label={t('issue.privateKey')} value={privateKeyPem} />
      </div>
      {register.isSuccess ? (
        <p role="status" className="text-sm text-success-fg">
          {t('issue.registered')}
        </p>
      ) : (
        <form
          id={failure.id}
          className="space-y-3 border-t border-line pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const ranges = String(data.get('allowedIpRanges'));
            register.mutate({
              name: String(data.get('name')).trim(),
              allowedIpRanges: ranges ? toList(ranges) : undefined,
            });
          }}
        >
          <p className="text-sm text-muted">{t('issue.registerHint')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <Input
              label={t('issue.credentialName')}
              required
              pattern=".*\S.*"
              name="name"
              defaultValue={name}
              readOnly={register.isPending}
              {...failure.field('name')}
            />
            <Input
              name="allowedIpRanges"
              label={t('credentialForm.allowedIpRanges')}
              hint={t('credentialForm.ipHint')}
              pattern=".*[^\s,].*"
              dir="ltr"
              readOnly={register.isPending}
              {...failure.field('allowedIpRanges')}
            />
            <Button type="submit" loading={register.isPending}>
              {t('issue.register')}
            </Button>
          </div>
          {failure.alert}
        </form>
      )}
    </div>
  );
}

export default function DeviceCertificate({ realm, identityId, name }: Device) {
  const { t } = useT('nhi');
  const registering = useIsMutating({
    mutationKey: ['nhi-register-certificate', realm, identityId],
  });
  const [open, setOpen] = useState(false);
  const issue = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (body: GenerateCertificateDto) =>
      generateDeviceCertificate(realm, body),
  });
  const failure = useFormFailure(issue.error, t('issue.failed'));
  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {t('issue.title')}
      </Button>
    );

  function close() {
    issue.reset();
    setOpen(false);
  }

  return (
    <div className="w-full space-y-3 rounded-lg border border-line p-4">
      <h3 className="font-semibold text-fg">{t('issue.title')}</h3>
      {issue.data ? (
        <>
          <IssuedCertificate
            realm={realm}
            identityId={identityId}
            name={issue.variables.name}
            {...issue.data}
          />
          <Button
            variant="secondary"
            disabled={registering > 0}
            onClick={close}
          >
            {t('common:actions.dismiss')}
          </Button>
        </>
      ) : (
        <form
          id={failure.id}
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (issue.isPending) return;
            const data = new FormData(event.currentTarget);
            issue.mutate({
              name: String(data.get('name')).trim(),
              subjectCommonName:
                String(data.get('subjectCommonName')).trim() || undefined,
              subjectOrganization:
                String(data.get('subjectOrganization')).trim() || undefined,
              subjectAlternativeNames:
                String(data.get('subjectAlternativeNames')).trim() || undefined,
              keyAlgorithm: data.get('keyAlgorithm') as CertificateAlgorithm,
              validityDays: Number(data.get('validityDays')),
            });
          }}
        >
          <p className="text-sm text-muted">{t('issue.hint')}</p>
          <fieldset
            disabled={issue.isPending}
            className="grid gap-3 sm:grid-cols-2"
          >
            <Input
              name="name"
              label={t('issue.credentialName')}
              defaultValue={name}
              required
              pattern=".*\S.*"
              {...failure.field('name')}
            />
            <Input
              name="subjectCommonName"
              label={t('issue.commonName')}
              defaultValue={name}
              {...failure.field('subjectCommonName')}
            />
            <Input
              name="subjectOrganization"
              label={t('issue.organization')}
              {...failure.field('subjectOrganization')}
            />
            <Input
              name="subjectAlternativeNames"
              dir="ltr"
              label={t('issue.sans')}
              {...failure.field('subjectAlternativeNames')}
            />
            <div className="sm:col-span-2">
              <CertificateOptions field={failure.field} />
            </div>
          </fieldset>
          {failure.alert}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              disabled={issue.isPending}
              onClick={close}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" loading={issue.isPending}>
              {t('issue.title')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
