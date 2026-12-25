import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  initiateDomainVerification,
  verifyDomain,
  type Organization,
} from '../../api/organizations';
import { Alert, Button, Ltr } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useT } from '../../i18n';
import CopyValueButton from '../identity-providers/CopyValueButton';
import { useFormFeedback } from '../identity-providers/useFormFeedback';

interface Props {
  realmName: string;
  slug: string;
  domains: string[];
  canWrite: boolean;
}

export default function OrganizationDomains({
  realmName,
  slug,
  domains,
  canWrite,
}: Props) {
  const { t, rich } = useT('organizations');
  const client = useQueryClient();
  const [domain, setDomain] = useState('');
  const start = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () =>
      initiateDomainVerification(realmName, slug, domain.trim()),
  });
  const verify = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (pending: string) => verifyDomain(realmName, slug, pending),
    onSuccess: (result) => {
      if (!result.verified) return;
      setDomain('');
      start.reset();
      const queryKey = ['organization', realmName, slug];
      client.setQueryData<Organization>(
        queryKey,
        (org) =>
          org && {
            ...org,
            verifiedDomains: [
              ...new Set([...(org.verifiedDomains ?? []), result.domain]),
            ],
          },
      );
      client.invalidateQueries({ queryKey });
      client.invalidateQueries({ queryKey: ['organizations', realmName] });
    },
  });
  const challenge = start.data;
  const startFeedback = useFormFeedback(start.error);
  const verifyFeedback = useFormFeedback(verify.error);
  const alreadyVerified = domains.includes(domain.trim().toLowerCase());

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-muted">
        {t('sso.verifiedDomains')}
      </h3>
      {domains.length > 0 ? (
        <ul
          className="flex flex-wrap gap-2"
          aria-label={t('sso.verifiedDomains')}
        >
          {domains.map((d) => (
            <li
              key={d}
              className="break-all rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg"
            >
              <Ltr>{d}</Ltr>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-subtle">{t('sso.noDomains')}</p>
      )}
      {canWrite &&
        (challenge ? (
          <div className="space-y-3 rounded-md border border-line bg-sunken p-4 text-sm">
            <p role="status">
              {rich('dns.pending', { domain: <Ltr>{challenge.domain}</Ltr> })}
            </p>
            <p className="text-muted">{t('dns.instructions')}</p>
            {(['txtRecord', 'txtValue'] as const).map((key) => {
              const label = t(`dns.${key}`);
              return (
                <div key={key}>
                  <label
                    className="text-xs font-medium text-muted"
                    htmlFor={key}
                  >
                    {label}
                  </label>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <input
                      id={key}
                      dir="ltr"
                      readOnly
                      value={challenge[key]}
                      onFocus={(e) => e.currentTarget.select()}
                      className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 font-mono text-xs"
                    />
                    <CopyValueButton
                      value={challenge[key]}
                      label={t('dns.copy', { label })}
                      failed={t('copyFailed')}
                    />
                  </div>
                </div>
              );
            })}
            {verifyFeedback.summary}
            {verify.data && !verify.data.verified && (
              <Alert>{t('dns.notVerified')}</Alert>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                loading={verify.isPending}
                onClick={() => verify.mutate(challenge.domain)}
              >
                {t('dns.verify')}
              </Button>
              <Button
                variant="secondary"
                disabled={verify.isPending}
                onClick={() => {
                  start.reset();
                  verify.reset();
                }}
              >
                {t('common:actions.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!domain.trim() || alreadyVerified) return;
              verify.reset();
              start.mutate();
            }}
          >
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label
                  htmlFor="field-org-domain"
                  className="mb-1 block text-xs font-medium text-muted"
                >
                  {t('dns.domain')}
                </label>
                <input
                  id="field-org-domain"
                  {...startFeedback.field('domain')}
                  required
                  dir="ltr"
                  disabled={start.isPending}
                  className="rounded-md border border-line-strong bg-surface px-3 py-2 text-sm"
                  value={domain}
                  onChange={(e) => {
                    setDomain(e.target.value);
                    start.reset();
                    verify.reset();
                  }}
                />
                {startFeedback.message('domain')}
              </div>
              <Button
                type="submit"
                loading={start.isPending}
                disabled={!domain.trim() || alreadyVerified}
              >
                {t('dns.start')}
              </Button>
            </div>
            {startFeedback.summary}
            {alreadyVerified && (
              <p role="status" className="text-sm text-success-fg">
                {t('dns.alreadyVerified')}
              </p>
            )}
            {verify.data?.verified && (
              <Alert role="status" variant="success">
                {t(
                  verify.data.alreadyVerified
                    ? 'dns.alreadyVerified'
                    : 'dns.verified',
                )}
              </Alert>
            )}
          </form>
        ))}
    </section>
  );
}
