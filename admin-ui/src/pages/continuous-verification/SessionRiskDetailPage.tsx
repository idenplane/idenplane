import { useParams, Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSessionRisk,
  getDevicePosture,
  getNetworkContext,
  triggerSessionRiskReevaluation,
  type SessionProfileDetail,
  type DevicePostureRecord,
  type NetworkContextRecord,
  type ContinuousRiskEvent,
} from '../../api/continuousVerification';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useState } from 'react';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, useFormat, type TranslationKey } from '../../i18n';
import { Button, EmptyState, Ltr, QueryState } from '../../components/ui';
import { ActionBadge, RiskLevelBadge } from './RiskBadges';

type Key = TranslationKey<'continuous-verification'>;

const COMPLIANCE_LABELS: Record<string, Key> = {
  COMPLIANT: 'device.compliance.compliant',
  NON_COMPLIANT: 'device.compliance.nonCompliant',
  UNKNOWN: 'device.compliance.unknown',
};

// ─── Status Badge ─────────────────────────────────────────────────────────────

function StatusBadge({
  profile,
}: {
  profile: SessionProfileDetail['profile'];
}) {
  const { t } = useT('continuous-verification');
  if (profile.terminateSession) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
        {t('detail.status.terminate')}
      </span>
    );
  }
  if (profile.stepUpRequired) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
        {t('detail.status.stepUpRequired')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
      {t('detail.status.normal')}
    </span>
  );
}

// ─── Score Display ────────────────────────────────────────────────────────────

function ScoreDisplay({
  label,
  value,
  maxValue = 100,
}: {
  label: string;
  value: number;
  maxValue?: number;
}) {
  const format = useFormat();
  const percentage = (value / maxValue) * 100;
  const colorClass =
    percentage >= 70
      ? 'text-danger'
      : percentage >= 40
        ? 'text-warning'
        : 'text-success';

  return (
    <div className="text-center">
      <div className={`text-3xl font-bold ${colorClass}`}>
        {format.number(value, { maximumFractionDigits: 0 })}
      </div>
      <div className="mt-1 text-xs text-subtle">{label}</div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-sunken">
        <div
          className={`h-full rounded-full ${percentage >= 70 ? 'bg-danger' : percentage >= 40 ? 'bg-warning' : 'bg-success'}`}
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
}

// ─── Device Posture Card ──────────────────────────────────────────────────────

function DevicePostureCard({ posture }: { posture: DevicePostureRecord }) {
  const { t } = useT('continuous-verification');
  const format = useFormat();
  const complianceKey =
    COMPLIANCE_LABELS[posture.complianceStatus ?? 'UNKNOWN'];
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <h4 className="text-sm font-semibold text-fg">{t('device.title')}</h4>
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
            posture.complianceStatus === 'COMPLIANT'
              ? 'bg-success-soft text-success-fg'
              : posture.complianceStatus === 'NON_COMPLIANT'
                ? 'bg-danger-soft text-danger-fg'
                : 'bg-sunken text-muted'
          }`}
        >
          {complianceKey ? t(complianceKey) : posture.complianceStatus}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <span className="text-subtle">{t('device.os')}</span>{' '}
          <Ltr className="font-medium text-fg">
            {posture.osType} {posture.osVersion}
          </Ltr>
        </div>
        <div>
          <span className="text-subtle">{t('device.diskEncryption')}</span>{' '}
          <span
            className={posture.diskEncrypted ? 'text-success' : 'text-danger'}
          >
            {posture.diskEncrypted == null
              ? t('device.compliance.unknown')
              : posture.diskEncrypted
                ? t('common:status.yes')
                : t('common:status.no')}
          </span>
        </div>
        <div>
          <span className="text-subtle">{t('device.screenLock')}</span>{' '}
          <span
            className={
              posture.screenLockEnabled ? 'text-success' : 'text-danger'
            }
          >
            {posture.screenLockEnabled
              ? t('common:status.enabled')
              : t('common:status.disabled')}
          </span>
        </div>
        <div>
          <span className="text-subtle">{t('device.managed')}</span>{' '}
          <span
            className={posture.managedDevice ? 'text-success' : 'text-muted'}
          >
            {posture.managedDevice
              ? t('common:status.yes')
              : t('common:status.no')}
          </span>
        </div>
        <div>
          <span className="text-subtle">{t('device.jailbreak')}</span>{' '}
          <span className={posture.jailbroken ? 'text-danger' : 'text-success'}>
            {posture.jailbroken
              ? t('device.detected')
              : t('device.notDetected')}
          </span>
        </div>
        <div>
          <span className="text-subtle">{t('device.firewall')}</span>{' '}
          <span
            className={posture.firewallEnabled ? 'text-success' : 'text-muted'}
          >
            {posture.firewallEnabled == null
              ? t('device.compliance.unknown')
              : posture.firewallEnabled
                ? t('common:status.enabled')
                : t('common:status.disabled')}
          </span>
        </div>
        <div>
          <span className="text-subtle">{t('device.antivirus')}</span>{' '}
          <span
            className={posture.antivirusEnabled ? 'text-success' : 'text-muted'}
          >
            {posture.antivirusEnabled == null
              ? t('device.compliance.unknown')
              : posture.antivirusEnabled
                ? t('device.active')
                : t('device.inactive')}
          </span>
        </div>
      </div>

      <p className="mt-2 text-xs text-subtle">
        {t('device.lastReported', {
          date: format.dateTime(posture.reportedAt),
        })}
      </p>
    </div>
  );
}

// ─── Network Context Card ──────────────────────────────────────────────────────

function NetworkContextCard({ network }: { network: NetworkContextRecord }) {
  const { t } = useT('continuous-verification');
  const format = useFormat();
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <h4 className="text-sm font-semibold text-fg">{t('network.title')}</h4>
        <div className="flex flex-wrap gap-1">
          {network.isVpn && (
            <span className="inline-flex rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-fg">
              {t('network.vpn')}
            </span>
          )}
          {network.isTor && (
            <span className="inline-flex rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
              {t('network.tor')}
            </span>
          )}
          {network.isProxy && (
            <span className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
              {t('network.proxy')}
            </span>
          )}
          {network.isDatacenter && (
            <span className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
              {t('network.datacenter')}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div className="col-span-2">
          <span className="text-subtle">{t('network.ipAddress')}</span>{' '}
          <Ltr className="font-medium text-fg">{network.ipAddress}</Ltr>
          {network.ipVersion && (
            <span className="ms-2 text-subtle">
              {t('network.ipVersion', { version: network.ipVersion })}
            </span>
          )}
        </div>
        {network.geoVelocity === 'IMPOSSIBLE' && (
          <div className="col-span-2 rounded-md bg-warning-soft px-2 py-1 text-warning-fg">
            {t('network.geoVelocityAnomaly')}
          </div>
        )}
        {network.geoCountry && (
          <div>
            <span className="text-subtle">{t('network.country')}</span>{' '}
            <span className="font-medium text-fg">{network.geoCountry}</span>
          </div>
        )}
        {network.geoCity && (
          <div>
            <span className="text-subtle">{t('network.city')}</span>{' '}
            <span className="font-medium text-fg">{network.geoCity}</span>
          </div>
        )}
        {network.isp && (
          <div className="col-span-2">
            <span className="text-subtle">{t('network.isp')}</span>{' '}
            <span className="font-medium text-fg">{network.isp}</span>
          </div>
        )}
        {network.asn && (
          <div>
            <span className="text-subtle">{t('network.asn')}</span>{' '}
            <Ltr className="font-medium text-fg">{network.asn}</Ltr>
          </div>
        )}
        {network.networkType && (
          <div>
            <span className="text-subtle">{t('network.networkType')}</span>{' '}
            <span className="font-medium text-fg">{network.networkType}</span>
          </div>
        )}
      </div>

      <p className="mt-2 text-xs text-subtle">
        {t('network.captured', { date: format.dateTime(network.capturedAt) })}
      </p>
    </div>
  );
}

// ─── Signal Type Badge ────────────────────────────────────────────────────────

const SIGNAL_TYPES: Record<string, { bg: string; text: string; label: Key }> = {
  device_posture: {
    bg: 'bg-info-soft',
    text: 'text-info-fg',
    label: 'signal.devicePosture',
  },
  network_context: {
    bg: 'bg-warning-soft',
    text: 'text-warning-fg',
    label: 'signal.networkContext',
  },
  behavioral_biometrics: {
    bg: 'bg-success-soft',
    text: 'text-success-fg',
    label: 'signal.behavioralBiometrics',
  },
  impossible_travel: {
    bg: 'bg-danger-soft',
    text: 'text-danger-fg',
    label: 'signal.impossibleTravel',
  },
  baseline_monitor: {
    bg: 'bg-sunken',
    text: 'text-muted',
    label: 'signal.baselineMonitor',
  },
};

function SignalTypeBadge({ type }: { type: string }) {
  const { t } = useT('continuous-verification');
  const c = SIGNAL_TYPES[type];
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${c?.bg ?? 'bg-sunken'} ${c?.text ?? 'text-muted'}`}
    >
      {c ? t(c.label) : <Ltr>{type}</Ltr>}
    </span>
  );
}

// ─── Recent Events Table ──────────────────────────────────────────────────────

function TriggeredSignals({ signals }: Pick<ContinuousRiskEvent, 'signals'>) {
  const { t } = useT('continuous-verification');
  const triggered = signals.filter(
    (signal) => signal.triggered && !signal.unknown,
  );
  if (!triggered.length)
    return <span className="text-subtle">{t('events.none')}</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {triggered.map((signal) => (
        <SignalTypeBadge key={signal.name} type={signal.name} />
      ))}
    </div>
  );
}

function RecentEventsTable({ events }: { events: ContinuousRiskEvent[] }) {
  const { t } = useT('continuous-verification');
  const format = useFormat();
  if (events.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-surface p-6 text-center text-sm text-subtle">
        {t('events.empty')}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
      <table className="min-w-full divide-y divide-line text-sm">
        <thead className="bg-sunken">
          <tr>
            <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('events.col.time')}
            </th>
            <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('events.col.signal')}
            </th>
            <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('events.col.riskChange')}
            </th>
            <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
              {t('events.col.action')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {events.slice(0, 10).map((event) => (
            <tr key={event.id} className="hover:bg-hover">
              <td className="whitespace-nowrap px-4 py-3 text-xs text-subtle">
                {format.dateTime(event.evaluatedAt)}
              </td>
              <td className="whitespace-nowrap px-4 py-3">
                <TriggeredSignals signals={event.signals} />
              </td>
              <td className="whitespace-nowrap px-4 py-3">
                <span className="text-subtle">
                  {format.number(event.riskScoreBefore, {
                    maximumFractionDigits: 0,
                  })}
                </span>
                <span className="mx-1 text-subtle">
                  {t('events.changeArrow')}
                </span>
                <span
                  className={
                    event.riskScoreAfter > event.riskScoreBefore
                      ? 'font-medium text-danger'
                      : 'font-medium text-success'
                  }
                >
                  {format.number(event.riskScoreAfter, {
                    maximumFractionDigits: 0,
                  })}
                </span>
              </td>
              <td className="whitespace-nowrap px-4 py-3">
                <ActionBadge action={event.action} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function SessionRiskDetailPage() {
  const { t } = useT('continuous-verification');
  const { name, sessionId } = useParams<{ name: string; sessionId: string }>();
  const query = useQuery({
    queryKey: ['sessionRisk', name, sessionId],
    queryFn: () => getSessionRisk(name!, sessionId!),
    enabled: !!name && !!sessionId,
    refetchInterval: 30_000,
    meta: { feedback: 'local' },
  });

  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {query.data && name && sessionId && (
        <SessionDetails
          key={`${name}/${sessionId}`}
          realmName={name}
          sessionId={sessionId}
          sessionData={query.data}
        />
      )}
    </QueryState>
  );
}

function SessionDetails({
  realmName,
  sessionId,
  sessionData,
}: {
  realmName: string;
  sessionId: string;
  sessionData: SessionProfileDetail;
}) {
  const { t, rich } = useT('continuous-verification');
  const format = useFormat();
  const notify = useNotify();
  const canWrite = useCanWriteRealm();
  const queryClient = useQueryClient();
  const [showReevaluateConfirm, setShowReevaluateConfirm] = useState(false);

  const devicePosture = useQuery<DevicePostureRecord[]>({
    queryKey: ['devicePosture', realmName, sessionId],
    queryFn: () => getDevicePosture(realmName, sessionId),
    meta: { feedback: 'local' },
  });

  const networkContext = useQuery<NetworkContextRecord[]>({
    queryKey: ['networkContext', realmName, sessionId],
    queryFn: () => getNetworkContext(realmName, sessionId),
    meta: { feedback: 'local' },
  });

  const reevaluateMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => triggerSessionRiskReevaluation(realmName, sessionId),
    onSuccess: () => {
      notify('success', ['continuous-verification', 'detail.reevaluated']);
      for (const key of ['sessionRisk', 'networkContext', 'devicePosture']) {
        queryClient.invalidateQueries({
          queryKey: [key, realmName, sessionId],
        });
      }
      queryClient.invalidateQueries({
        queryKey: ['sessionRiskProfiles', realmName],
      });
      queryClient.invalidateQueries({
        queryKey: ['continuousRiskDashboard', realmName],
      });
    },
  });

  const { profile, recentEvents } = sessionData;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3">
            <Link
              to={`/console/realms/${realmName}/risk-dashboard`}
              className="text-sm text-subtle hover:text-fg"
            >
              {t('detail.backToDashboard')}
            </Link>
          </div>
          <h1 className="mt-2 text-2xl font-bold text-fg">
            {t('detail.title')}
          </h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('detail.subtitle', {
              session: (
                <Ltr className="font-mono text-muted">
                  {sessionId?.slice(0, 8)}...
                </Ltr>
              ),
              realm: <Ltr className="font-medium">{realmName}</Ltr>,
            })}
          </p>
        </div>
        <div className="flex gap-3">
          <Button
            variant="secondary"
            onClick={() => setShowReevaluateConfirm(true)}
            disabled={!canWrite}
            loading={reevaluateMutation.isPending}
            loadingLabel={t('detail.reevaluating')}
          >
            {t('detail.reevaluate')}
          </Button>
        </div>
      </div>

      {/* Session Profile Overview */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg">
            {t('detail.riskProfile')}
          </h2>
          <StatusBadge profile={profile} />
        </div>

        <div className="mb-6 grid grid-cols-2 gap-8 sm:grid-cols-4">
          <ScoreDisplay label={t('col.riskScore')} value={profile.riskScore} />
          <ScoreDisplay
            label={t('col.trustScore')}
            value={profile.trustScore}
          />
          <ScoreDisplay
            label={t('col.riskLevel')}
            value={
              profile.riskLevel === 'CRITICAL'
                ? 100
                : profile.riskLevel === 'HIGH'
                  ? 75
                  : profile.riskLevel === 'MEDIUM'
                    ? 50
                    : 25
            }
          />
          <div className="text-center">
            <RiskLevelBadge level={profile.riskLevel} />
            <div className="mt-1 text-xs text-subtle">
              {t('detail.currentLevel')}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-line pt-4 text-sm sm:grid-cols-4">
          <div>
            <span className="text-subtle">{t('detail.userId')}</span>{' '}
            <Link
              to={`/console/realms/${realmName}/users/${profile.userId}`}
              className="font-medium text-accent hover:text-accent"
            >
              <Ltr>{profile.userId}</Ltr>
            </Link>
          </div>
          <div>
            <span className="text-subtle">{t('detail.sessionId')}</span>{' '}
            <Ltr className="break-all font-mono text-muted">
              {profile.sessionId}
            </Ltr>
          </div>
          <div>
            <span className="text-subtle">{t('detail.lastEvaluated')}</span>{' '}
            <span className="text-muted">
              {profile.lastEvaluatedAt
                ? format.dateTime(profile.lastEvaluatedAt)
                : '—'}
            </span>
          </div>
          <div>
            <span className="text-subtle">{t('detail.updated')}</span>{' '}
            <span className="text-muted">
              {format.dateTime(profile.updatedAt)}
            </span>
          </div>
        </div>
      </div>

      {/* Context Cards */}
      <div className="grid gap-4 lg:grid-cols-2">
        <QueryState
          query={devicePosture}
          loading={t('common:status.loading')}
          failed={t('device.failed')}
          empty={
            !devicePosture.data?.length && (
              <EmptyState title={t('device.empty')} />
            )
          }
        >
          {devicePosture.data?.[0] && (
            <DevicePostureCard posture={devicePosture.data[0]} />
          )}
        </QueryState>
        <QueryState
          query={networkContext}
          loading={t('common:status.loading')}
          failed={t('network.failed')}
          empty={
            !networkContext.data?.length && (
              <EmptyState title={t('network.empty')} />
            )
          }
        >
          {networkContext.data?.[0] && (
            <NetworkContextCard network={networkContext.data[0]} />
          )}
        </QueryState>
      </div>

      {/* Signal Details */}
      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="mb-4 text-lg font-semibold text-fg">
          {t('detail.signalDetails')}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-md border border-line p-4">
            <h3 className="mb-2 text-sm font-medium text-muted">
              {t('signal.devicePosture')}
            </h3>
            <pre className="overflow-auto text-xs text-muted">
              {JSON.stringify(profile.devicePosture, null, 2)}
            </pre>
          </div>
          <div className="rounded-md border border-line p-4">
            <h3 className="mb-2 text-sm font-medium text-muted">
              {t('signal.networkContext')}
            </h3>
            <pre className="overflow-auto text-xs text-muted">
              {JSON.stringify(profile.networkContext, null, 2)}
            </pre>
          </div>
          <div className="rounded-md border border-line p-4">
            <h3 className="mb-2 text-sm font-medium text-muted">
              {t('signal.behavioralBiometrics')}
            </h3>
            <pre className="overflow-auto text-xs text-muted">
              {JSON.stringify(profile.behavioralSignals, null, 2)}
            </pre>
          </div>
        </div>
      </div>

      {/* Recent Risk Events */}
      <div>
        <h2 className="mb-4 text-lg font-semibold text-fg">
          {t('events.title')}
        </h2>
        <RecentEventsTable events={recentEvents} />
      </div>

      <ConfirmDialog
        isOpen={showReevaluateConfirm && canWrite}
        title={t('detail.reevaluateConfirmTitle')}
        message={t('detail.reevaluateConfirmMessage')}
        onConfirm={() => reevaluateMutation.mutateAsync()}
        onClose={() => setShowReevaluateConfirm(false)}
      />
    </div>
  );
}
