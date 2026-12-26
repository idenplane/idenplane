import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getNhiIdentityById,
  updateNhiIdentity,
  deleteNhiIdentity,
  activateNhiIdentity,
  suspendNhiIdentity,
  reactivateNhiIdentity,
  decommissionNhiIdentity,
  getNhiCredentials,
  revokeNhiCredential,
  rotateNhiCredential,
  createNhiCredential,
  type NhiPkiRuleField,
} from '../../api/nhi';
import type {
  NhiIdentity,
  NhiIdentityType,
  NhiLifecycleStatus,
  NhiCredential,
  NhiCredentialStatus,
  NhiCredentialType,
  NhiTlsAuthMode,
} from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import NhiOAuthClientPanel from './NhiOAuthClientPanel';
import NhiRotateCertificateDialog from './NhiRotateCertificateDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import {
  Alert,
  Button,
  EmptyState,
  Input,
  Ltr,
  QueryState,
} from '../../components/ui';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { toList } from './listFields';
import { useFormFailure } from './useFormFailure';
import CopyValue from './CopyValue';
import DeviceCertificate from './DeviceCertificate';
import { useFormat, useT, type TranslationKey } from '../../i18n';
import {
  credentialTypeKeys,
  identityTypeBadgeKeys,
  lifecycleStatusKeys,
} from './labels';

// ── Helpers ───────────────────────────────────────────────────────────────────

const identityTypeColors: Record<NhiIdentityType, string> = {
  IOT_DEVICE: 'bg-info-soft text-info-fg',
  AI_AGENT: 'bg-purple-100 text-purple-700',
  SERVICE: 'bg-warning-soft text-warning-fg',
  MACHINE_TO_MACHINE: 'bg-success-soft text-success-fg',
};

const statusColors: Record<NhiLifecycleStatus, string> = {
  PROVISIONING: 'bg-warning-soft text-warning-fg',
  ACTIVE: 'bg-success-soft text-success-fg',
  SUSPENDED: 'bg-warning-soft text-warning-fg',
  DECOMMISSIONED: 'bg-sunken text-muted',
};

const lifecycleActions = {
  activate: activateNhiIdentity,
  suspend: suspendNhiIdentity,
  reactivate: reactivateNhiIdentity,
  decommission: decommissionNhiIdentity,
};

const nextAction = {
  PROVISIONING: { action: 'activate', pending: 'detail.activating' },
  ACTIVE: { action: 'suspend', pending: 'detail.suspending' },
  SUSPENDED: { action: 'reactivate', pending: 'detail.reactivating' },
  DECOMMISSIONED: null,
} as const;

const credentialTypeColors: Record<NhiCredentialType, string> = {
  API_KEY: 'bg-accent-soft text-accent',
  CERTIFICATE: 'bg-emerald-100 text-emerald-700',
  MTLS: 'bg-emerald-100 text-emerald-700',
  JWT: 'bg-rose-100 text-rose-700',
  OAUTH: 'bg-rose-100 text-rose-700',
};

const credentialStatusBadges: Record<
  NhiCredentialStatus,
  { label: TranslationKey<'nhi'>; className: string }
> = {
  active: {
    label: 'credentials.status.active',
    className: 'bg-success-soft text-success-fg',
  },
  grace: {
    label: 'credentials.status.grace',
    className: 'bg-warning-soft text-warning-fg',
  },
  revoked: {
    label: 'credentials.status.revoked',
    className: 'bg-danger-soft text-danger-fg',
  },
  expired: {
    label: 'credentials.status.expired',
    className: 'bg-sunken text-muted',
  },
  not_yet_valid: {
    label: 'credentials.status.notYetValid',
    className: 'bg-warning-soft text-warning-fg',
  },
  disabled: {
    label: 'credentials.status.disabled',
    className: 'bg-sunken text-muted',
  },
  identity_inactive: {
    label: 'credentials.status.identityInactive',
    className: 'bg-sunken text-muted',
  },
};

const pkiRuleLabels: Record<NhiPkiRuleField, TranslationKey<'nhi'>> = {
  tlsClientAuthSubjectDn: 'credentialForm.rule.subjectDn',
  tlsClientAuthSanDns: 'credentialForm.rule.sanDns',
  tlsClientAuthSanUri: 'credentialForm.rule.sanUri',
  tlsClientAuthSanIp: 'credentialForm.rule.sanIp',
  tlsClientAuthSanEmail: 'credentialForm.rule.sanEmail',
};

/** A rotated or ended certificate credential cannot be rotated again. */
function canRotate(cred: NhiCredential): boolean {
  if (cred.revoked) return false;
  if (!cred.tlsAuthMode) {
    return cred.credentialType === 'API_KEY' || cred.credentialType === 'OAUTH';
  }
  return !cred.supersededById && cred.status !== 'expired';
}

/** Where a JWT credential's public keys come from. */
type JwtKeySource = 'publicKeyPem' | 'jwksUri' | 'jwksFromIssuer';

/** The empty create-credential form. */
const EMPTY_CREDENTIAL_FORM = {
  credentialType: 'API_KEY' as NhiCredentialType,
  name: '',
  expiresAt: '',
  allowedIpRanges: '',
  rotationRequired: false,
  tlsAuthMode: '' as '' | NhiTlsAuthMode,
  certificatePem: '',
  ruleField: 'tlsClientAuthSanDns' as NhiPkiRuleField,
  ruleValue: '',
  jwtKeySource: 'publicKeyPem' as JwtKeySource,
  jwtPublicKeyPem: '',
  jwtJwksUri: '',
  jwtIssuer: '',
  jwtSubject: '',
  jwtAudience: '',
  jwtSigningAlgorithm: '',
  jwtMaxAssertionLifetime: '',
};

/** What a JWT credential sends: its public keys and the optional claim rules. */
function jwtFields(form: typeof EMPTY_CREDENTIAL_FORM) {
  return {
    ...(form.jwtKeySource === 'publicKeyPem'
      ? { publicKeyPem: form.jwtPublicKeyPem }
      : form.jwtKeySource === 'jwksUri'
        ? { jwksUri: form.jwtJwksUri }
        : { jwksFromIssuer: true }),
    ...(form.jwtIssuer ? { jwtIssuer: form.jwtIssuer } : {}),
    ...(form.jwtSubject ? { jwtSubject: form.jwtSubject } : {}),
    ...(form.jwtAudience ? { jwtAudience: form.jwtAudience } : {}),
    ...(form.jwtSigningAlgorithm
      ? { jwtSigningAlgorithm: form.jwtSigningAlgorithm }
      : {}),
    ...(form.jwtMaxAssertionLifetime
      ? { jwtMaxAssertionLifetime: Number(form.jwtMaxAssertionLifetime) }
      : {}),
  };
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function NhiDetailPage() {
  const { t } = useT('nhi');
  const { name, id } = useParams<{ name: string; id: string }>();
  const query = useQuery({
    queryKey: ['nhi-identity', name, id],
    queryFn: () => getNhiIdentityById(name!, id!),
    enabled: !!name && !!id,
    meta: { feedback: 'local' },
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && id && query.data && (
        <IdentityDetails
          key={`${name}/${id}`}
          identity={query.data}
          name={name}
          id={id}
        />
      )}
    </QueryState>
  );
}

function IdentityDetails({
  identity,
  name,
  id,
}: {
  identity: NhiIdentity;
  name: string;
  id: string;
}) {
  const canWrite = useCanWriteRealm();
  const { t, rich } = useT('nhi');
  const format = useFormat();
  const notify = useNotify();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showDelete, setShowDelete] = useState(false);
  const [showCreateCredential, setShowCreateCredential] = useState(false);
  const [revoking, setRevoking] = useState<NhiCredential | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    'suspend' | 'decommission' | null
  >(null);
  const [rotatingCredential, setRotatingCredential] =
    useState<NhiCredential | null>(null);

  // Create credential form state
  const [credForm, setCredForm] = useState(EMPTY_CREDENTIAL_FORM);

  const credentialQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['nhi-credentials', name, id],
    queryFn: () => getNhiCredentials(name, id),
  });
  const credentials = credentialQuery.data ?? [];
  function refreshCredentials() {
    queryClient.invalidateQueries({ queryKey: ['nhi-credentials', name, id] });
    queryClient.invalidateQueries({ queryKey: ['nhi-rotation-status', name] });
  }

  const [form, setForm] = useState({
    name: '',
    description: '',
    agentPurpose: '',
    enabled: true,
  });

  // Seed the editable form from fetched data when the loaded identity changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededIdentity, setSeededIdentity] = useState<typeof identity>();
  if (identity !== seededIdentity) {
    setSeededIdentity(identity);
    // A lifecycle-only change should leave unsaved settings in the form.
    if (
      !seededIdentity ||
      identity.lifecycleStatus === 'DECOMMISSIONED' ||
      identity.name !== seededIdentity.name ||
      identity.description !== seededIdentity.description ||
      identity.agentPurpose !== seededIdentity.agentPurpose ||
      identity.enabled !== seededIdentity.enabled
    ) {
      setForm({
        name: identity.name || '',
        description: identity.description || '',
        agentPurpose: identity.agentPurpose || '',
        enabled: identity.enabled,
      });
    }
  }

  const updateMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateNhiIdentity(name, id, {
        name: form.name,
        description: form.description || null,
        agentPurpose: form.agentPurpose || null,
        enabled: form.enabled,
      }),
    onSuccess: (updated) => {
      notify('success', ['nhi', 'detail.updated']);
      queryClient.invalidateQueries({ queryKey: ['nhi-identity', name, id] });
      queryClient.invalidateQueries({ queryKey: ['nhi-identities', name] });
      if (updated.enabled !== identity.enabled) {
        queryClient.invalidateQueries({
          queryKey: ['nhi-credentials', name, id],
        });
      }
    },
  });

  const updateFailure = useFormFailure(
    updateMutation.error,
    t('detail.updateFailed'),
  );

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteNhiIdentity(name, id),
    onSuccess: () => {
      notify('success', ['nhi', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['nhi-identities', name] });
      queryClient.invalidateQueries({
        queryKey: ['nhi-rotation-status', name],
      });
      navigate(`/console/realms/${name}/nhi`);
    },
  });

  const lifecycle = useActionMutation({
    feedback: 'local',
    mutationKey: ['nhi-lifecycle', name, id],
    mutationFn: (action: keyof typeof lifecycleActions) =>
      lifecycleActions[action](name, id),
    onSuccess: async (updated, action) => {
      const queryKey = ['nhi-identity', name, id];
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, updated);
      notify('success', ['nhi', `detail.${action}Success`]);
    },
    onError: () => {
      // Another admin may have changed the status since this page loaded.
      queryClient.invalidateQueries({ queryKey: ['nhi-identity', name, id] });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['nhi-identities', name] });
      refreshCredentials();
      queryClient.invalidateQueries({ queryKey: ['nhi-audit-logs', name] });
    },
  });

  const revokeCredentialMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (credentialId: string) =>
      revokeNhiCredential(name, id, credentialId),
    onSuccess: () => {
      notify('success', ['nhi', 'credentials.revoked']);
      refreshCredentials();
    },
  });

  const rotateCredentialMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (credentialId: string) =>
      rotateNhiCredential(name, id, credentialId),
    onSuccess: refreshCredentials,
  });

  const createCredentialMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () =>
      createNhiCredential(name, id, {
        credentialType: credForm.credentialType,
        name: credForm.name,
        expiresAt: credForm.expiresAt || undefined,
        allowedIpRanges: credForm.allowedIpRanges
          ? toList(credForm.allowedIpRanges)
          : undefined,
        rotationRequired: credForm.rotationRequired,
        ...(credForm.credentialType === 'CERTIFICATE' && credForm.tlsAuthMode
          ? { tlsAuthMode: credForm.tlsAuthMode }
          : {}),
        ...(credForm.credentialType === 'CERTIFICATE' &&
        credForm.tlsAuthMode !== 'PKI' &&
        credForm.certificatePem
          ? { certificatePem: credForm.certificatePem }
          : {}),
        ...(credForm.credentialType === 'CERTIFICATE' &&
        credForm.tlsAuthMode === 'PKI'
          ? { [credForm.ruleField]: credForm.ruleValue }
          : {}),
        ...(credForm.credentialType === 'JWT' ? jwtFields(credForm) : {}),
      }),
    onSuccess: (data) => {
      refreshCredentials();
      setShowCreateCredential(false);
      setCredForm(EMPTY_CREDENTIAL_FORM);
      if (!data.plainKey) notify('success', ['nhi', 'credentials.created']);
    },
  });
  const createFailure = useFormFailure(
    createCredentialMutation.error,
    t('credentialForm.failed'),
  );
  const newKey =
    createCredentialMutation.data?.plainKey ??
    rotateCredentialMutation.data?.newCredential.plainKey;

  function dismissKey() {
    createCredentialMutation.reset();
    rotateCredentialMutation.reset();
  }

  function closeCredentialForm() {
    if (createCredentialMutation.isPending) return;
    setShowCreateCredential(false);
    setCredForm(EMPTY_CREDENTIAL_FORM);
    createCredentialMutation.reset();
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite && !isDecommissioned && !identityBusy) updateMutation.mutate();
  }

  const isDecommissioned = identity.lifecycleStatus === 'DECOMMISSIONED';
  const next = nextAction[identity.lifecycleStatus];
  const identityBusy =
    lifecycle.isPending || updateMutation.isPending || deleteMutation.isPending;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-fg">{identity.name}</h1>
            <span
              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                identityTypeColors[identity.identityType]
              }`}
            >
              {t(identityTypeBadgeKeys[identity.identityType])}
            </span>
            <span
              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                statusColors[identity.lifecycleStatus]
              }`}
            >
              {t(lifecycleStatusKeys[identity.lifecycleStatus])}
            </span>
          </div>
          <p className="mt-1 text-sm text-subtle">
            {identity.description || t('detail.noDescription')}
            {identity.certificateFingerprint && (
              <span className="ms-2 text-success">
                · {t('detail.certificateRecorded')}
              </span>
            )}
          </p>
        </div>

        {next && canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() =>
                next.action === 'suspend'
                  ? setConfirmAction('suspend')
                  : lifecycle.mutate(next.action)
              }
              disabled={identityBusy}
              loading={
                lifecycle.isPending && lifecycle.variables === next.action
              }
              loadingLabel={t(next.pending)}
            >
              {t(`detail.${next.action}`)}
            </Button>
            <Button
              variant="danger"
              onClick={() => setConfirmAction('decommission')}
              disabled={identityBusy}
              loading={
                lifecycle.isPending && lifecycle.variables === 'decommission'
              }
              loadingLabel={t('detail.decommissioning')}
            >
              {t('detail.decommission')}
            </Button>
            <Button
              variant="danger"
              onClick={() => setShowDelete(true)}
              disabled={identityBusy}
              loading={deleteMutation.isPending}
            >
              {t('common:actions.delete')}
            </Button>
          </div>
        )}
      </div>

      {identity.lifecycleStatus === 'ACTIVE' && !identity.enabled && (
        <p className="text-sm text-warning-fg">{t('detail.disabledHint')}</p>
      )}
      {lifecycle.isError &&
        (lifecycle.variables === 'activate' ||
          lifecycle.variables === 'reactivate') &&
        !isAuthInterruption(lifecycle.error) && (
          <Alert title={t(`detail.${lifecycle.variables}Failed`)}>
            {normalizeApiError(lifecycle.error, {}).message}
          </Alert>
        )}

      {/* Settings form */}
      <form
        id={updateFailure.id}
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <h2 className="text-lg font-semibold text-fg">
          {t('detail.settings')}
        </h2>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="field-nhi-name"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.name')}
            </label>
            <input
              id="field-nhi-name"
              {...updateFailure.field('name')}
              type="text"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              disabled={isDecommissioned || !canWrite || identityBusy}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none disabled:cursor-not-allowed disabled:bg-sunken disabled:text-subtle"
            />
          </div>
          <div>
            <label
              htmlFor="field-nhi-agentPurpose"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('detail.agentPurpose')}
            </label>
            <input
              id="field-nhi-agentPurpose"
              {...updateFailure.field('agentPurpose')}
              type="text"
              value={form.agentPurpose}
              onChange={(e) =>
                setForm({ ...form, agentPurpose: e.target.value })
              }
              disabled={isDecommissioned || !canWrite || identityBusy}
              placeholder={t('detail.agentPurposePlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none disabled:cursor-not-allowed disabled:bg-sunken disabled:text-subtle"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="field-nhi-description"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('detail.description')}
          </label>
          <textarea
            id="field-nhi-description"
            {...updateFailure.field('description')}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            disabled={isDecommissioned || !canWrite || identityBusy}
            rows={2}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none disabled:cursor-not-allowed disabled:bg-sunken disabled:text-subtle"
          />
        </div>

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="nhi-enabled"
              {...updateFailure.field('enabled')}
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              disabled={isDecommissioned || !canWrite || identityBusy}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent disabled:cursor-not-allowed"
            />
            <label
              htmlFor="nhi-enabled"
              className="text-sm font-medium text-muted"
            >
              {t('detail.enabled')}
            </label>
          </div>
        </div>

        {/* Permission Scopes */}
        {identity.permissionScopes && identity.permissionScopes.length > 0 && (
          <div className="border-t border-line pt-4">
            <h3 className="mb-2 text-sm font-medium text-fg">
              {t('detail.permissionScopes')}
            </h3>
            <div className="flex flex-wrap gap-2">
              {identity.permissionScopes.map((scope) => (
                <span
                  key={scope}
                  className="inline-flex items-center rounded-full bg-sunken px-3 py-1 text-sm font-medium text-muted"
                >
                  <Ltr>{scope}</Ltr>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Tags */}
        {identity.tags && identity.tags.length > 0 && (
          <div className="border-t border-line pt-4">
            <h3 className="mb-2 text-sm font-medium text-fg">
              {t('detail.tags')}
            </h3>
            <div className="flex flex-wrap gap-2">
              {identity.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-600"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        {updateFailure.alert}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={!canWrite || identityBusy || isDecommissioned}
            loading={updateMutation.isPending}
            loadingLabel={t('common:status.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      {/* Certificate info */}
      {identity.certificateFingerprint && (
        <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-fg">
            {t('certificate.title')}
          </h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <div>
              <dt className="text-subtle">{t('certificate.fingerprint')}</dt>
              <dd className="mt-0.5 font-mono text-fg break-all">
                <Ltr>{identity.certificateFingerprint}</Ltr>
              </dd>
            </div>
            {identity.certificateSubject && (
              <div>
                <dt className="text-subtle">{t('certificate.subject')}</dt>
                <dd className="mt-0.5 font-mono text-fg">
                  <Ltr>{identity.certificateSubject}</Ltr>
                </dd>
              </div>
            )}
            {identity.certificateNotBefore && (
              <div>
                <dt className="text-subtle">{t('certificate.validFrom')}</dt>
                <dd className="mt-0.5 text-fg">
                  {format.dateTime(identity.certificateNotBefore)}
                </dd>
              </div>
            )}
            {identity.certificateNotAfter && (
              <div>
                <dt className="text-subtle">{t('certificate.validUntil')}</dt>
                <dd className="mt-0.5 text-fg">
                  {format.dateTime(identity.certificateNotAfter)}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      <NhiOAuthClientPanel
        realmName={name}
        identityId={id}
        readOnly={isDecommissioned || !canWrite}
      />

      {/* Credentials section */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-fg">
            {t('credentials.title')}
          </h2>
          {!isDecommissioned && canWrite && (
            <>
              <Button
                disabled={!!newKey}
                onClick={() => setShowCreateCredential(true)}
              >
                {t('credentials.create')}
              </Button>
              <DeviceCertificate
                realm={name}
                identityId={id}
                name={identity.name}
              />
            </>
          )}
        </div>
        {newKey && canWrite && !isDecommissioned && (
          <div className="space-y-3 rounded-md bg-success-soft p-4 text-sm text-success-fg">
            <p role="status">{t('newCredential.notice')}</p>
            <code className="block break-all rounded-md bg-surface p-3 text-fg">
              <Ltr>{newKey}</Ltr>
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <CopyValue value={newKey} />
              <Button variant="secondary" size="sm" onClick={dismissKey}>
                {t('common:actions.dismiss')}
              </Button>
            </div>
          </div>
        )}
        <QueryState
          query={credentialQuery}
          loading={t('credentials.loading')}
          failed={t('credentials.loadFailed')}
          empty={
            !credentials.length && <EmptyState title={t('credentials.empty')} />
          }
        >
          <div className="overflow-x-auto rounded-lg border border-line">
            <table
              className="min-w-full divide-y divide-line"
              aria-label={t('credentials.title')}
            >
              <thead className="bg-sunken">
                <tr>
                  <th
                    scope="col"
                    className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('credentials.col.name')}
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('credentials.col.type')}
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('credentials.col.keyPrefix')}
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('credentials.col.expires')}
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('credentials.col.status')}
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('credentials.col.rotation')}
                  </th>
                  <th scope="col" className="relative px-4 py-3">
                    <span className="sr-only">
                      {t('credentials.col.actions')}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line bg-surface">
                {credentials.map((cred) => (
                  <tr key={cred.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-fg">
                      {cred.name}
                      {cred.certSubject && (
                        <p className="text-xs text-subtle">
                          <Ltr>{cred.certSubject}</Ltr>
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          credentialTypeColors[cred.credentialType]
                        }`}
                      >
                        {t(credentialTypeKeys[cred.credentialType])}
                      </span>
                      {(cred.credentialType === 'CERTIFICATE' ||
                        cred.credentialType === 'MTLS') && (
                        <p className="mt-1 text-xs text-muted">
                          {cred.tlsAuthMode === 'SELF_SIGNED'
                            ? t('credentials.selfSigned')
                            : cred.tlsAuthMode === 'PKI'
                              ? t('credentials.pki')
                              : t('credentialForm.clientAuthNone')}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm font-mono text-subtle">
                      {cred.certThumbprintS256 ? (
                        <Ltr className="block max-w-44 whitespace-normal break-all text-xs">
                          {t('credentials.thumbprint', {
                            value: cred.certThumbprintS256,
                          })}
                        </Ltr>
                      ) : cred.keyPrefix ? (
                        <Ltr>{cred.keyPrefix}</Ltr>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
                      {cred.certNotAfter && (
                        <p>
                          {t('certificate.validUntil')}{' '}
                          {format.dateTime(cred.certNotAfter)}
                        </p>
                      )}
                      {cred.expiresAt
                        ? format.date(cred.expiresAt)
                        : !cred.certNotAfter && t('credentials.never')}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm">
                      {cred.status && !cred.revoked ? (
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                            credentialStatusBadges[cred.status].className
                          }`}
                          title={
                            cred.status === 'grace' && cred.rotationGraceUntil
                              ? t('credentials.worksUntil', {
                                  date: format.dateTime(
                                    cred.rotationGraceUntil,
                                  ),
                                })
                              : cred.tlsAuthMode === 'SELF_SIGNED'
                                ? t('credentials.thumbprint', {
                                    value: cred.certThumbprintS256 ?? '',
                                  })
                                : undefined
                          }
                        >
                          {t(credentialStatusBadges[cred.status].label)}
                        </span>
                      ) : cred.revoked ? (
                        <span className="inline-flex rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
                          {t('credentials.status.revoked')}
                        </span>
                      ) : !cred.tlsAuthMode &&
                        (cred.credentialType === 'CERTIFICATE' ||
                          cred.credentialType === 'MTLS') ? (
                        <span className="text-subtle">
                          {t('credentials.stored')}
                        </span>
                      ) : cred.enabled ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          {t('credentials.status.active')}
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
                          {t('credentials.status.disabled')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-sm">
                      {cred.rotationRequired ? (
                        <span className="text-warning">
                          {t('credentials.rotationRequired')}
                        </span>
                      ) : (
                        <span className="text-subtle">
                          {t('credentials.rotationOptional')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-end text-sm">
                      {!cred.revoked && !isDecommissioned && (
                        <div className="flex items-center justify-end gap-2">
                          {canRotate(cred) && canWrite && (
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={() => setRotatingCredential(cred)}
                              disabled={!!newKey}
                              loading={
                                rotateCredentialMutation.isPending &&
                                rotatingCredential?.id === cred.id
                              }
                            >
                              {t('credentials.rotate')}
                            </Button>
                          )}
                          {canWrite && (
                            <Button
                              size="xs"
                              variant="danger"
                              onClick={() => setRevoking(cred)}
                              loading={
                                revokeCredentialMutation.isPending &&
                                revoking?.id === cred.id
                              }
                            >
                              {t('credentials.revoke')}
                            </Button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>
      </div>

      {/* Metadata */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('metadata.title')}</h2>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <div>
            <dt className="text-subtle">{t('metadata.id')}</dt>
            <dd className="mt-0.5 font-mono text-fg break-all">
              <Ltr>{identity.id}</Ltr>
            </dd>
          </div>
          <div>
            <dt className="text-subtle">{t('metadata.realmId')}</dt>
            <dd className="mt-0.5 font-mono text-fg break-all">
              <Ltr>{identity.realmId}</Ltr>
            </dd>
          </div>
          <div>
            <dt className="text-subtle">{t('metadata.created')}</dt>
            <dd className="mt-0.5 text-fg">
              {format.dateTime(identity.createdAt)}
            </dd>
          </div>
          <div>
            <dt className="text-subtle">{t('metadata.updated')}</dt>
            <dd className="mt-0.5 text-fg">
              {format.dateTime(identity.updatedAt)}
            </dd>
          </div>
          {identity.suspendedAt && (
            <div>
              <dt className="text-subtle">{t('metadata.suspendedAt')}</dt>
              <dd className="mt-0.5 text-fg">
                {format.dateTime(identity.suspendedAt)}
              </dd>
            </div>
          )}
          {identity.decommissionedAt && (
            <div>
              <dt className="text-subtle">{t('metadata.decommissionedAt')}</dt>
              <dd className="mt-0.5 text-fg">
                {format.dateTime(identity.decommissionedAt)}
              </dd>
            </div>
          )}
        </dl>
      </div>

      {/* Create credential dialog */}
      {showCreateCredential && canWrite && !isDecommissioned && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={closeCredentialForm}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-credential-title"
            className="relative z-10 max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-surface p-6 shadow-xl"
          >
            <h3
              id="create-credential-title"
              className="text-lg font-semibold text-fg"
            >
              {t('credentials.create')}
            </h3>
            <form
              id={createFailure.id}
              onSubmit={(e) => {
                e.preventDefault();
                if (!createCredentialMutation.isPending)
                  createCredentialMutation.mutate();
              }}
              className="mt-4 space-y-4"
            >
              <div>
                <label
                  htmlFor="field-cred-type"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('credentialForm.type')}
                </label>
                <select
                  id="field-cred-type"
                  {...createFailure.field('credentialType')}
                  value={credForm.credentialType}
                  onChange={(e) =>
                    setCredForm({
                      ...credForm,
                      credentialType: e.target.value as NhiCredentialType,
                    })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="API_KEY">
                    {t('credentialForm.typeApiKey')}
                  </option>
                  <option value="CERTIFICATE">
                    {t('credentialForm.typeCertificate')}
                  </option>
                  <option value="JWT">{t('credentialForm.typeJwt')}</option>
                  <option value="OAUTH">{t('credentialForm.typeOauth')}</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="field-cred-name"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('credentialForm.name')}
                </label>
                <input
                  id="field-cred-name"
                  {...createFailure.field('name')}
                  type="text"
                  value={credForm.name}
                  onChange={(e) =>
                    setCredForm({ ...credForm, name: e.target.value })
                  }
                  required
                  placeholder={t('credentialForm.namePlaceholder')}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>

              {credForm.credentialType === 'CERTIFICATE' && (
                <>
                  <div>
                    <label
                      htmlFor="field-cred-tls-mode"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.clientAuth')}
                    </label>
                    <select
                      id="field-cred-tls-mode"
                      {...createFailure.field('tlsAuthMode')}
                      value={credForm.tlsAuthMode}
                      onChange={(e) =>
                        setCredForm({
                          ...credForm,
                          tlsAuthMode: e.target.value as '' | NhiTlsAuthMode,
                        })
                      }
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    >
                      <option value="">
                        {t('credentialForm.clientAuthNone')}
                      </option>
                      <option value="SELF_SIGNED">
                        {t('credentialForm.clientAuthSelfSigned')}
                      </option>
                      <option value="PKI">
                        {t('credentialForm.clientAuthPki')}
                      </option>
                    </select>
                  </div>
                  {credForm.tlsAuthMode === 'PKI' ? (
                    <div className="flex gap-2">
                      <select
                        aria-label={t('credentialForm.rule')}
                        value={credForm.ruleField}
                        onChange={(e) =>
                          setCredForm({
                            ...credForm,
                            ruleField: e.target.value as NhiPkiRuleField,
                          })
                        }
                        className="rounded-md border border-line-strong px-2 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                      >
                        {(Object.keys(pkiRuleLabels) as NhiPkiRuleField[]).map(
                          (field) => (
                            <option key={field} value={field}>
                              {t(pkiRuleLabels[field])}
                            </option>
                          ),
                        )}
                      </select>
                      <input
                        aria-label={t('credentialForm.ruleValue')}
                        {...createFailure.field(credForm.ruleField)}
                        dir="ltr"
                        type="text"
                        required
                        value={credForm.ruleValue}
                        onChange={(e) =>
                          setCredForm({
                            ...credForm,
                            ruleValue: e.target.value,
                          })
                        }
                        placeholder={t('credentialForm.ruleValuePlaceholder')}
                        className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div>
                      <label
                        htmlFor="field-cred-pem"
                        className="mb-1.5 block text-sm font-medium text-muted"
                      >
                        {t('credentialForm.certificatePem')}
                      </label>
                      <textarea
                        id="field-cred-pem"
                        {...createFailure.field('certificatePem')}
                        rows={5}
                        required={credForm.tlsAuthMode === 'SELF_SIGNED'}
                        value={credForm.certificatePem}
                        onChange={(e) =>
                          setCredForm({
                            ...credForm,
                            certificatePem: e.target.value,
                          })
                        }
                        dir="ltr"
                        translate="no"
                        placeholder="-----BEGIN CERTIFICATE-----"
                        className="w-full rounded-md border border-line-strong px-3 py-2 font-mono text-xs shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                      />
                      <p className="mt-1 text-xs text-subtle">
                        {t('certificateOnlyHint')}
                      </p>
                    </div>
                  )}
                </>
              )}

              {credForm.credentialType === 'JWT' && (
                <>
                  <div>
                    <label
                      htmlFor="field-cred-jwt-keys"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.publicKeys')}
                    </label>
                    <select
                      id="field-cred-jwt-keys"
                      {...createFailure.field('jwksFromIssuer')}
                      value={credForm.jwtKeySource}
                      onChange={(e) =>
                        setCredForm({
                          ...credForm,
                          jwtKeySource: e.target.value as JwtKeySource,
                        })
                      }
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    >
                      <option value="publicKeyPem">
                        {t('credentialForm.keySourcePem')}
                      </option>
                      <option value="jwksUri">
                        {t('credentialForm.keySourceJwksUri')}
                      </option>
                      <option value="jwksFromIssuer">
                        {t('credentialForm.keySourceIssuer')}
                      </option>
                    </select>
                  </div>
                  {credForm.jwtKeySource === 'jwksFromIssuer' ? (
                    <p className="text-xs text-subtle">
                      {rich('credentialForm.issuerDiscoveryHint', {
                        path: <Ltr>/.well-known/openid-configuration</Ltr>,
                        field: <Ltr>jwks_uri</Ltr>,
                      })}
                    </p>
                  ) : credForm.jwtKeySource === 'publicKeyPem' ? (
                    <div>
                      <label
                        htmlFor="field-cred-jwt-pem"
                        className="mb-1.5 block text-sm font-medium text-muted"
                      >
                        {t('credentialForm.publicKeyPem')}
                      </label>
                      <textarea
                        id="field-cred-jwt-pem"
                        {...createFailure.field('publicKeyPem')}
                        rows={5}
                        required
                        value={credForm.jwtPublicKeyPem}
                        onChange={(e) =>
                          setCredForm({
                            ...credForm,
                            jwtPublicKeyPem: e.target.value,
                          })
                        }
                        dir="ltr"
                        translate="no"
                        placeholder="-----BEGIN PUBLIC KEY-----"
                        className="w-full rounded-md border border-line-strong px-3 py-2 font-mono text-xs shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                      />
                      <p className="mt-1 text-xs text-subtle">
                        {t('credentialForm.publicKeyHint')}
                      </p>
                    </div>
                  ) : (
                    <div>
                      <label
                        htmlFor="field-cred-jwt-uri"
                        className="mb-1.5 block text-sm font-medium text-muted"
                      >
                        {t('credentialForm.jwksUri')}
                      </label>
                      <input
                        id="field-cred-jwt-uri"
                        {...createFailure.field('jwksUri')}
                        type="url"
                        required
                        value={credForm.jwtJwksUri}
                        onChange={(e) =>
                          setCredForm({
                            ...credForm,
                            jwtJwksUri: e.target.value,
                          })
                        }
                        dir="ltr"
                        placeholder="https://workload.example.com/jwks.json"
                        className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                      />
                    </div>
                  )}
                  <div>
                    <label
                      htmlFor="field-cred-jwt-alg"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.signingAlgorithm')}
                    </label>
                    <select
                      id="field-cred-jwt-alg"
                      {...createFailure.field('jwtSigningAlgorithm')}
                      value={credForm.jwtSigningAlgorithm}
                      onChange={(e) =>
                        setCredForm({
                          ...credForm,
                          jwtSigningAlgorithm: e.target.value,
                        })
                      }
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    >
                      <option value="">
                        {t('credentialForm.anyAlgorithm')}
                      </option>
                      <option value="RS256">RS256</option>
                      <option value="PS256">PS256</option>
                      <option value="PS384">PS384</option>
                      <option value="PS512">PS512</option>
                      <option value="ES256">ES256</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="field-cred-jwt-iss"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.issuer')}
                    </label>
                    <input
                      id="field-cred-jwt-iss"
                      {...createFailure.field('jwtIssuer')}
                      type="text"
                      required={
                        credForm.jwtKeySource === 'jwksFromIssuer' ||
                        credForm.jwtSubject !== ''
                      }
                      value={credForm.jwtIssuer}
                      onChange={(e) =>
                        setCredForm({ ...credForm, jwtIssuer: e.target.value })
                      }
                      dir="ltr"
                      placeholder={t('credentialForm.issuerPlaceholder')}
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="field-cred-jwt-aud"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.audience')}
                    </label>
                    <input
                      id="field-cred-jwt-aud"
                      {...createFailure.field('jwtAudience')}
                      type="text"
                      value={credForm.jwtAudience}
                      onChange={(e) =>
                        setCredForm({
                          ...credForm,
                          jwtAudience: e.target.value,
                        })
                      }
                      dir="ltr"
                      placeholder={t('credentialForm.audiencePlaceholder')}
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="field-cred-jwt-sub"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.subject')}
                    </label>
                    <input
                      id="field-cred-jwt-sub"
                      {...createFailure.field('jwtSubject')}
                      type="text"
                      value={credForm.jwtSubject}
                      onChange={(e) =>
                        setCredForm({ ...credForm, jwtSubject: e.target.value })
                      }
                      dir="ltr"
                      placeholder={t('credentialForm.subjectPlaceholder')}
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    />
                    <p className="mt-1 text-xs text-subtle">
                      {t('credentialForm.subjectHint')}
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="field-cred-jwt-lifetime"
                      className="mb-1.5 block text-sm font-medium text-muted"
                    >
                      {t('credentialForm.maxLifetime')}
                    </label>
                    <input
                      id="field-cred-jwt-lifetime"
                      {...createFailure.field('jwtMaxAssertionLifetime')}
                      type="number"
                      min={60}
                      max={86400}
                      value={credForm.jwtMaxAssertionLifetime}
                      onChange={(e) =>
                        setCredForm({
                          ...credForm,
                          jwtMaxAssertionLifetime: e.target.value,
                        })
                      }
                      placeholder="300"
                      className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                    />
                    <p className="mt-1 text-xs text-subtle">
                      {rich('credentialForm.maxLifetimeHint', {
                        claim: <Ltr>exp</Ltr>,
                      })}
                    </p>
                  </div>
                </>
              )}

              {credForm.credentialType === 'OAUTH' && (
                <p className="text-xs text-subtle">
                  {rich('credentialForm.oauthHint', {
                    basic: <Ltr>client_secret_basic</Ltr>,
                    post: <Ltr>client_secret_post</Ltr>,
                  })}
                </p>
              )}

              <Input
                label={t('credentialForm.allowedIpRanges')}
                hint={t('credentialForm.ipHint')}
                dir="ltr"
                pattern=".*[^\s,].*"
                value={credForm.allowedIpRanges}
                onChange={(event) =>
                  setCredForm({
                    ...credForm,
                    allowedIpRanges: event.target.value,
                  })
                }
                {...createFailure.field('allowedIpRanges')}
              />
              <div>
                <label
                  htmlFor="field-cred-expires"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('credentialForm.expiresAt')}
                </label>
                <input
                  id="field-cred-expires"
                  {...createFailure.field('expiresAt')}
                  type="date"
                  value={credForm.expiresAt}
                  onChange={(e) =>
                    setCredForm({ ...credForm, expiresAt: e.target.value })
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="field-cred-rotation"
                  {...createFailure.field('rotationRequired')}
                  checked={credForm.rotationRequired}
                  onChange={(e) =>
                    setCredForm({
                      ...credForm,
                      rotationRequired: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                <label
                  htmlFor="field-cred-rotation"
                  className="text-sm font-medium text-muted"
                >
                  {t('credentialForm.rotationRequired')}
                </label>
              </div>

              {createFailure.alert}
              <div className="flex justify-end gap-3">
                <Button
                  variant="secondary"
                  onClick={closeCredentialForm}
                  disabled={createCredentialMutation.isPending}
                >
                  {t('common:actions.cancel')}
                </Button>
                <Button
                  type="submit"
                  loading={createCredentialMutation.isPending}
                  loadingLabel={t('credentialForm.creating')}
                >
                  {t('common:actions.create')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {canWrite && !isDecommissioned && (
        <>
          {rotatingCredential &&
            (rotatingCredential.tlsAuthMode ? (
              <NhiRotateCertificateDialog
                realmName={name}
                identityId={id}
                credential={rotatingCredential}
                onClose={() => setRotatingCredential(null)}
                onRotated={refreshCredentials}
              />
            ) : (
              <ConfirmDialog
                isOpen
                title={t('rotate.title', { name: rotatingCredential.name })}
                message={t('rotate.confirm')}
                onConfirm={() =>
                  rotateCredentialMutation.mutateAsync(rotatingCredential.id)
                }
                onClose={() => setRotatingCredential(null)}
              />
            ))}
          {revoking && (
            <ConfirmDialog
              isOpen
              title={t('credentials.revokeTitle')}
              message={t('credentials.revokeMessage', { name: revoking.name })}
              onConfirm={() =>
                revokeCredentialMutation.mutateAsync(revoking.id)
              }
              onClose={() => setRevoking(null)}
            />
          )}
          {confirmAction && (
            <ConfirmDialog
              isOpen
              title={t(`detail.${confirmAction}`)}
              message={t(`detail.${confirmAction}Confirm`, {
                name: identity.name,
              })}
              onConfirm={() => lifecycle.mutateAsync(confirmAction)}
              onClose={() => setConfirmAction(null)}
            />
          )}
          <ConfirmDialog
            isOpen={showDelete}
            title={t('detail.deleteTitle')}
            message={t('detail.deleteMessage', { name: identity.name })}
            onConfirm={() => deleteMutation.mutateAsync()}
            onClose={() => setShowDelete(false)}
          />
        </>
      )}
    </div>
  );
}
