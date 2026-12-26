import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCertificate,
  listCertificates,
  removeCertificate,
  type CertificateDetails,
  type CertificateRow,
  type CertificateScope,
} from '../../api/mtls';
import ConfirmDialog from '../../components/ConfirmDialog';
import {
  Button,
  Card,
  EmptyState,
  Icons,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormat, useT } from '../../i18n';
import CertificateForm from './CertificateForm';
import { ConfirmationReason } from './ConfirmationReason';

type SectionProps = { scope: CertificateScope; canWrite: boolean };

export default function CertificateSection({ scope, canWrite }: SectionProps) {
  const { t } = useT('mtls');
  const { kind } = scope;
  const [adding, setAdding] = useState(false);
  const query = useQuery({
    queryKey: ['mtls', scope],
    queryFn: () => listCertificates(scope),
    meta: { feedback: 'local' },
  });
  const rows = query.data ?? [];

  return (
    <Card>
      <section aria-label={t(`${kind}.title`)}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-lg font-semibold text-fg">
              {t(`${kind}.title`)}
            </h2>
            <p className="mt-1 text-sm text-muted">{t(`${kind}.hint`)}</p>
          </div>
          {canWrite && !adding && (
            <Button
              icon={Icons.Plus}
              variant={kind === 'revoked' ? 'danger' : 'primary'}
              onClick={() => setAdding(true)}
            >
              {t(`${kind}.add`)}
            </Button>
          )}
        </div>
        {canWrite && adding && (
          <CertificateForm scope={scope} onClose={() => setAdding(false)} />
        )}
        <QueryState
          query={query}
          loading={t(`${kind}.loading`)}
          failed={t(`${kind}.failed`)}
          empty={rows.length === 0 && <EmptyState title={t(`${kind}.empty`)} />}
        >
          <ul className="mt-4 divide-y divide-line border-t border-line">
            {rows.map((row) => (
              <Entry key={row.id} scope={scope} row={row} canWrite={canWrite} />
            ))}
          </ul>
        </QueryState>
      </section>
    </Card>
  );
}

function Identifier({ row }: { row: CertificateRow }) {
  const { t } = useT('mtls');
  return (
    <span className="block break-all">
      {'subject' in row && row.subject && (
        <Ltr className="font-medium text-fg">{row.subject}</Ltr>
      )}
      {row.x5tS256 && (
        <span className="block text-xs">
          {t('fingerprint')} <Ltr className="font-mono">{row.x5tS256}</Ltr>
        </span>
      )}
      {'issuerDn' in row && row.issuerDn && (
        <span className="block">
          {t('issuer')} <Ltr>{row.issuerDn}</Ltr> · {t('serial')}{' '}
          <Ltr className="font-mono">{row.serialNumber}</Ltr>
        </span>
      )}
    </span>
  );
}

function Entry({
  scope,
  row,
  canWrite,
}: SectionProps & { row: CertificateRow }) {
  const { t, rich } = useT('mtls');
  const format = useFormat();
  const { kind } = scope;
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const queryClient = useQueryClient();
  const notify = useNotify();
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: () => removeCertificate(scope, row.id),
    onSuccess: () => {
      notify('success', ['mtls', `${kind}.removed`]);
      queryClient.invalidateQueries({ queryKey: ['mtls', scope], exact: true });
    },
  });

  return (
    <li className="space-y-3 py-4 text-sm text-muted">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <Identifier row={row} />
          <p className="text-xs text-subtle">
            {'notAfter' in row
              ? t('expires', { date: format.dateTime(row.notAfter) })
              : t('revokedOn', { date: format.dateTime(row.createdAt) })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {t(expanded ? 'hideDetails' : 'inspect')}
          </Button>
          {canWrite && (
            <Button
              size="sm"
              variant="danger"
              loading={remove.isPending}
              onClick={() => {
                remove.reset();
                setConfirm(true);
              }}
            >
              {t(`${kind}.remove`)}
            </Button>
          )}
        </div>
      </div>
      {expanded && <Details scope={scope} id={row.id} />}
      <ConfirmDialog
        open={canWrite && confirm}
        title={t(`${kind}.remove`)}
        message={
          <>
            {rich(`${kind}.removeWarning`, {
              realm: <Ltr>{scope.realm}</Ltr>,
              client: kind === 'client' && (
                <Ltr className="break-all">{scope.clientName}</Ltr>
              ),
            })}
            <span className="mt-3 block max-h-32 overflow-auto">
              <Identifier row={row} />
            </span>
            <ConfirmationReason error={remove.error} />
          </>
        }
        confirmText={t(`${kind}.remove`)}
        onConfirm={() => remove.mutateAsync()}
        onClose={() => setConfirm(false)}
      />
    </li>
  );
}

function Details({ scope, id }: { scope: CertificateScope; id: string }) {
  const { t } = useT('mtls');
  const query = useQuery({
    queryKey: ['mtls', scope, id],
    queryFn: () => getCertificate(scope, id),
    gcTime: 0,
    meta: { feedback: 'local' },
  });

  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.failed')}
      notFound={t('detail.notFound')}
    >
      {query.data && <DetailFields data={query.data} />}
    </QueryState>
  );
}

function DetailFields({ data }: { data: CertificateDetails }) {
  const { t } = useT('mtls');
  const format = useFormat();
  const certificate = 'certificatePem' in data;
  const date = (value?: string) =>
    value && (
      <time dateTime={value}>
        {format.dateTime(value, { dateStyle: 'medium', timeStyle: 'long' })}
      </time>
    );
  const identifier = (value?: string | null) =>
    value && <Ltr className="break-all">{value}</Ltr>;
  const fields: [string, ReactNode][] = [];
  if (certificate) {
    fields.push(
      [t('subject'), identifier(data.subject)],
      [t('issuer'), identifier(data.issuer)],
      [t('notBefore'), date(data.notBefore)],
      [t('notAfter'), date(data.notAfter)],
    );
  } else {
    fields.push([t('issuer'), identifier(data.issuerDn)]);
  }
  fields.push(
    [t('serial'), identifier(data.serialNumber)],
    [t('fingerprint'), identifier(data.x5tS256)],
    [t(certificate ? 'added' : 'revokedAt'), date(data.createdAt)],
  );

  return (
    <div className="space-y-3 rounded-lg bg-sunken p-4">
      <dl className="grid gap-3 sm:grid-cols-2">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs font-medium text-muted">{label}</dt>
            <dd className="text-fg">{value || '—'}</dd>
          </div>
        ))}
        {!certificate && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium text-muted">{t('reason')}</dt>
            <dd className="break-words text-fg" dir="auto">
              {data.reason || '—'}
            </dd>
          </div>
        )}
      </dl>
      {certificate && (
        <details>
          <summary className="cursor-pointer text-sm font-medium text-accent">
            {t('pem')}
          </summary>
          <pre
            dir="ltr"
            className="mt-2 max-h-64 overflow-auto rounded-md bg-surface p-3 text-start text-xs text-fg"
          >
            {data.certificatePem}
          </pre>
        </details>
      )}
    </div>
  );
}
