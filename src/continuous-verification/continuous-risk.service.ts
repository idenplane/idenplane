import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { NetworkContextService } from './network-context.service.js';
import { DevicePostureService } from './device-posture.service.js';
import { ImpossibleTravelService } from '../risk-assessment/impossible-travel.service.js';
import { haversineDistance } from '../risk-assessment/risk-signals.js';
import { BehavioralBiometricsService } from './behavioral-biometrics.service.js';
import {
  evaluateCondition,
  eventAction,
  strongestAction,
  triggeredSignals,
} from './risk-policy-condition.js';
import {
  ContinuousRiskSignal,
  ContinuousRiskThresholds,
  ContinuousRiskAction,
  DevicePostureData,
  NetworkContextData,
  evaluateDevicePosture,
  evaluateNetworkContext,
  evaluateBehavioralBiometrics,
  aggregateContinuousSignals,
  determineContinuousAction,
} from './continuous-risk-signals.js';

// ─── Public API types ─────────────────────────────────────────────────────────

export interface ContinuousSessionContext {
  sessionId: string;
  userId: string;
  realmId: string;
  clientId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceFingerprint?: string | null;
  timestamp: Date;
}

export interface ContinuousRiskAssessmentResult {
  riskScore: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  trustScore: number;
  signals: ContinuousRiskSignal[];
  action: ContinuousRiskAction;
  devicePostureSignal: ContinuousRiskSignal;
  networkContextSignal: ContinuousRiskSignal;
  behavioralSignal: ContinuousRiskSignal;
  nextEvaluationAt: Date;
}

export interface PolicyEvaluationResult {
  policyId: string;
  policyName: string;
  fired: boolean;
  action: string;
  riskScoreContribution: number;
  reason?: string;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class ContinuousRiskAssessmentService {
  private readonly logger = new Logger(ContinuousRiskAssessmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly networkContext: NetworkContextService,
    private readonly biometrics: BehavioralBiometricsService,
    private readonly travel: ImpossibleTravelService,
    private readonly devices: DevicePostureService,
  ) {}

  /**
   * Main entry point: computes a full continuous risk assessment for the given
   * session context, persists the result, and returns it.
   */
  async assessContinuousRisk(
    context: ContinuousSessionContext,
    evaluationType:
      'PERIODIC' | 'EVENT_DRIVEN' | 'SCHEDULED' | 'MANUAL' = 'PERIODIC',
    triggerReason?: string,
  ): Promise<ContinuousRiskAssessmentResult> {
    // Fetch session risk profile
    const profile = await this.getOrCreateProfile(
      context.sessionId,
      context.realmId,
      context.userId,
      context.clientId,
    );
    // Older sessions may have a client only on the enrolled profile.
    const clientId = profile.clientId ?? context.clientId ?? null;

    // Fetch realm thresholds
    const realm = await this.prisma.realm.findUnique({
      where: { id: context.realmId },
      select: {
        riskThresholdStepUp: true,
        riskThresholdBlock: true,
      },
    });

    const thresholds: ContinuousRiskThresholds = {
      alertThreshold: 30,
      stepUpThreshold: realm?.riskThresholdStepUp ?? 50,
      blockThreshold: realm?.riskThresholdBlock ?? 80,
    };

    const {
      signals,
      deviceSignal,
      networkSignal,
      behavioralSignal,
      postureData,
      networkData,
      currentBiometricData,
      travelSignal,
    } = await this.collectSignals(context, true);
    // Keep severe findings from the manual path from being diluted by
    // additional normal signals in the shared weighted assessment.
    const riskScore = Math.max(
      aggregateContinuousSignals(signals),
      deviceSignal.triggered ? 0 : deviceSignal.score,
      postureData?.complianceStatus === 'NON_COMPLIANT' ||
        postureData?.jailbreakRoot
        ? 25
        : 0,
      networkData.vpnDetected ||
        networkData.proxyDetected ||
        networkData.torExitNode ||
        networkData.asnReputation === 'BLOCKED' ||
        networkData.asnReputation === 'SUSPICIOUS'
        ? 30
        : 0,
      behavioralSignal.score >= 30 ? 20 : 0,
      travelSignal?.score ?? 0,
    );
    const policies = await this.getActivePolicies(context.realmId, clientId);
    const policyResults = this.evaluatePolicies(
      signals,
      policies,
      profile.lastEvaluatedAt,
      context.timestamp,
    );

    const policyScoreContribution = policyResults
      .filter((r) => r.fired)
      .reduce((acc, r) => acc + r.riskScoreContribution, 0);

    const assessedScore = Math.min(100, riskScore + policyScoreContribution);
    const thresholdAction = determineContinuousAction(
      assessedScore,
      thresholds,
    );
    const decision = strongestAction(thresholdAction, policyResults);
    const pendingStepUp =
      profile.stepUpRequired &&
      profile.stepUpExpiresAt &&
      profile.stepUpExpiresAt > context.timestamp;
    // StepUpService derives the required ACR from the stored risk score. A
    // cooldown evaluation cannot lower WebAuthn to MFA during an active step-up.
    const finalScore =
      pendingStepUp && decision !== 'TERMINATE'
        ? Math.max(assessedScore, profile.riskScore)
        : assessedScore;
    const finalRiskLevel = this.scoreToRiskLevel(finalScore);
    // A repeat evaluation during cooldown must not cancel pending enforcement.
    const action =
      profile.terminateSession || decision === 'TERMINATE'
        ? 'TERMINATE'
        : pendingStepUp
          ? 'STEP_UP'
          : decision;
    const nextEvaluationAt =
      action === 'STEP_UP' && decision !== 'STEP_UP' && profile.stepUpExpiresAt
        ? profile.stepUpExpiresAt
        : this.calculateNextEvaluation(
            action,
            finalRiskLevel,
            context.timestamp,
          );

    // ── Calculate trust score (decays over time) ─────────────────────────────

    const trustScore = this.calculateTrustScore(
      profile.trustScore,
      finalRiskLevel,
      profile.lastEvaluatedAt ?? profile.createdAt,
      context.timestamp,
    );

    // ── Persist assessment ────────────────────────────────────────────────────

    await this.updateProfile(profile.id, {
      riskScore: finalScore,
      riskLevel: finalRiskLevel,
      trustScore,
      devicePosture: postureData
        ? (postureData as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
      networkContext: networkData as unknown as Prisma.InputJsonValue,
      behavioralSignals:
        currentBiometricData as unknown as Prisma.InputJsonValue,
      stepUpRequired: action === 'STEP_UP',
      stepUpReason:
        action === 'STEP_UP'
          ? pendingStepUp
            ? profile.stepUpReason
            : thresholdAction === 'STEP_UP'
              ? 'Risk threshold exceeded'
              : 'Risk policy matched'
          : null,
      // A new episode is announced again; a continuing one is not.
      ...(action === 'STEP_UP' ? {} : { stepUpNotifiedAt: null }),
      stepUpExpiresAt: action === 'STEP_UP' ? nextEvaluationAt : null,
      terminateSession: action === 'TERMINATE',
      terminationReason:
        action === 'TERMINATE'
          ? (profile.terminationReason ??
            (thresholdAction === 'TERMINATE'
              ? 'Critical risk threshold exceeded'
              : 'Risk policy matched'))
          : null,
      lastEvaluatedAt: context.timestamp,
      nextEvaluationAt,
    });

    // Persist risk event
    await this.prisma.continuousRiskEvent.create({
      data: {
        sessionId: context.sessionId,
        realmId: context.realmId,
        userId: context.userId,
        clientId,
        evaluationType,
        triggerReason: triggerReason ?? null,
        riskScoreBefore: profile.riskScore,
        riskScoreAfter: finalScore,
        riskLevelBefore: profile.riskLevel,
        riskLevelAfter: finalRiskLevel,
        trustScoreBefore: profile.trustScore,
        trustScoreAfter: trustScore,
        signals: signals as unknown as Prisma.InputJsonValue,
        policyEvaluations: policyResults as unknown as Prisma.InputJsonValue,
        action: eventAction(action),
        actionReason: action !== 'MONITOR' ? `Risk action: ${action}` : null,
        evaluatedAt: context.timestamp,
      },
    });

    this.logger.debug(
      `Continuous risk assessment sessionId=${context.sessionId} score=${finalScore} level=${finalRiskLevel} action=${action}`,
    );

    return {
      riskScore: finalScore,
      riskLevel: finalRiskLevel,
      trustScore,
      signals,
      action,
      devicePostureSignal: deviceSignal,
      networkContextSignal: networkSignal,
      behavioralSignal,
      nextEvaluationAt,
    };
  }

  /**
   * Records a device posture report from SDK/client.
   */
  async recordDevicePosture(
    sessionId: string,
    realmId: string,
    userId: string,
    deviceFingerprint: string,
    posture: {
      osType?: string | null;
      osVersion?: string | null;
      osBuild?: string | null;
      securityPatchLevel?: string | null;
      lastUpdateDate?: Date | null;
      diskEncrypted?: boolean | null;
      encryptionType?: string | null;
      antivirusEnabled?: boolean | null;
      antivirusName?: string | null;
      firewallEnabled?: boolean | null;
      screenLockEnabled?: boolean;
      lockTimeoutSeconds?: number | null;
      managedDevice?: boolean;
      mdmEnrollmentId?: string | null;
      jailbroken?: boolean;
      deviceTrustTier?: string;
      complianceStatus?: string | null;
      complianceDetails?: unknown;
    },
  ): Promise<void> {
    await this.prisma.devicePostureRecord.create({
      data: {
        sessionId,
        realmId,
        userId,
        deviceFingerprint,
        osType: posture.osType ?? null,
        osVersion: posture.osVersion ?? null,
        osBuild: posture.osBuild ?? null,
        securityPatchLevel: posture.securityPatchLevel ?? null,
        lastUpdateDate: posture.lastUpdateDate ?? null,
        diskEncrypted: posture.diskEncrypted ?? null,
        encryptionType: posture.encryptionType ?? null,
        antivirusEnabled: posture.antivirusEnabled ?? null,
        antivirusName: posture.antivirusName ?? null,
        firewallEnabled: posture.firewallEnabled ?? null,
        screenLockEnabled: posture.screenLockEnabled ?? false,
        lockTimeoutSeconds: posture.lockTimeoutSeconds ?? null,
        managedDevice: posture.managedDevice ?? false,
        mdmEnrollmentId: posture.mdmEnrollmentId ?? null,
        jailbroken: posture.jailbroken ?? false,
        deviceTrustTier: posture.deviceTrustTier ?? 'UNKNOWN',
        complianceStatus: posture.complianceStatus ?? null,
        complianceDetails:
          (posture.complianceDetails as Prisma.InputJsonValue) ?? null,
      },
    });

    this.logger.debug(`Device posture recorded for sessionId=${sessionId}`);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private async getOrCreateProfile(
    sessionId: string,
    realmId: string,
    userId: string,
    clientId?: string | null,
  ) {
    const existing = await this.prisma.sessionRiskProfile.findUnique({
      where: { sessionId },
    });
    if (existing) return existing;

    return this.prisma.sessionRiskProfile.create({
      data: {
        sessionId,
        realmId,
        userId,
        clientId: clientId ?? null,
        riskScore: 0,
        riskLevel: 'LOW',
        trustScore: 100,
        stepUpRequired: false,
        terminateSession: false,
      },
    });
  }

  private async updateProfile(
    id: string,
    data: {
      riskScore?: number;
      riskLevel?: string;
      trustScore?: number;
      devicePosture?: Prisma.InputJsonValue | typeof Prisma.DbNull;
      networkContext?: Prisma.InputJsonValue;
      behavioralSignals?: Prisma.InputJsonValue;
      stepUpRequired?: boolean;
      stepUpReason?: string | null;
      stepUpExpiresAt?: Date | null;
      terminateSession?: boolean;
      terminationReason?: string | null;
      lastEvaluatedAt?: Date;
      nextEvaluationAt?: Date | null;
    },
  ): Promise<void> {
    await this.prisma.sessionRiskProfile.update({
      where: { id },
      data,
    });
  }

  private async getLatestDevicePosture(sessionId: string) {
    return this.prisma.devicePostureRecord.findFirst({
      where: { sessionId },
      orderBy: { reportedAt: 'desc' },
    });
  }

  private buildDevicePostureData(record: {
    osVersion?: string | null;
    osBuild?: string | null;
    securityPatchLevel?: string | null;
    lastUpdateDate?: Date | null;
    diskEncrypted?: boolean | null;
    antivirusEnabled?: boolean | null;
    firewallEnabled?: boolean | null;
    screenLockEnabled?: boolean;
    managedDevice?: boolean;
    jailbroken?: boolean;
    complianceStatus?: string | null;
  }): DevicePostureData {
    const patchDate = record.securityPatchLevel
      ? new Date(record.securityPatchLevel)
      : record.lastUpdateDate;

    return {
      osVersion: record.osVersion ?? null,
      osBuild: record.osBuild ?? null,
      patchLevel: record.securityPatchLevel ?? null,
      encryptedDisk: record.diskEncrypted ?? false,
      screenLockEnabled: record.screenLockEnabled ?? false,
      antivirusActive: record.antivirusEnabled ?? false,
      firewallActive: record.firewallEnabled ?? false,
      jailbreakRoot: record.jailbroken ?? false,
      customFirmware: false,
      MDMEnrolled: record.managedDevice ?? false,
      lastSecurityScan: patchDate ?? null,
      complianceStatus:
        (record.complianceStatus as
          'COMPLIANT' | 'NON_COMPLIANT' | 'UNKNOWN') ?? 'UNKNOWN',
    };
  }

  /**
   * The session's network context: the one captured for it at sign-in
   * (SessionRiskEnrollment) or by an earlier evaluation, else captured now.
   *
   * VPN, proxy, Tor and hosting come from NetworkContextService's geo-IP
   * lookup, where the provider has them (ip-api does; MaxMind does not, and
   * without a provider, GEOIP_PROVIDER=none, they stay false). They used to
   * be hard-coded false here.
   *
   * The capture is reused rather than repeated on every evaluation: a
   * session keeps the address it was created from, so a new lookup would
   * give the same answer while sending the address to the provider again.
   */
  private async buildNetworkContextData(
    context: ContinuousSessionContext,
    live: boolean,
  ): Promise<NetworkContextData> {
    const record =
      (await this.networkContext.getLastNetworkContext(context.sessionId)) ??
      (live && context.ipAddress
        ? await this.networkContext.captureNetworkContext(
            context.sessionId,
            context.realmId,
            context.userId,
            context.ipAddress,
          )
        : null);
    if (record) return this.networkContext.toNetworkContextData(record);

    return {
      ipAddress: null,
      isp: null,
      asn: null,
      vpnDetected: false,
      proxyDetected: false,
      torExitNode: false,
      datacenter: false,
      asnReputation: 'NEUTRAL',
      country: null,
      city: null,
      latitude: null,
      longitude: null,
    };
  }

  /** A test reads the latest telemetry without enrollment, capture or geo-IP requests. */
  async previewSignals(context: ContinuousSessionContext) {
    const { signals } = await this.collectSignals(context, false);
    return signals;
  }

  private async collectSignals(
    context: ContinuousSessionContext,
    live: boolean,
  ) {
    const { sessionId, userId } = context;
    const [posture, networkData, baseline, samples] = await Promise.all([
      this.getLatestDevicePosture(sessionId),
      this.buildNetworkContextData(context, live),
      this.biometrics.getBaselineProfile(userId),
      this.prisma.behavioralSample.findMany({
        where: { sessionId },
        orderBy: { collectedAt: 'desc' },
        take: 10,
      }),
    ]);
    const postureData = posture ? this.buildDevicePostureData(posture) : null;
    const currentBiometricData = this.biometrics.computeCurrentProfile(samples);
    // A full window may cover just the last few seconds of a long session.
    // Do not treat its span as the length of the session.
    if (samples.length === 10 && baseline.avgSessionDuration > 0) {
      const first = await this.prisma.behavioralSample.findFirst({
        where: { sessionId },
        orderBy: { collectedAt: 'asc' },
        select: { collectedAt: true },
      });
      if (first) {
        currentBiometricData.sessionDuration =
          (samples[0].collectedAt.getTime() - first.collectedAt.getTime()) /
          60_000;
      }
    }
    const deviceSignal = evaluateDevicePosture(postureData);
    // As in the former session evaluator, an untrusted fingerprint adds
    // points but does not by itself mean a posture check failed.
    const fingerprint = context.deviceFingerprint ?? posture?.deviceFingerprint;
    if (
      posture &&
      fingerprint &&
      !deviceSignal.triggered &&
      !(await this.devices.isDeviceTrusted(
        context.realmId,
        userId,
        fingerprint,
      ))
    ) {
      deviceSignal.score = 5;
      deviceSignal.reason = 'Device fingerprint is not trusted';
    }
    const networkSignal = evaluateNetworkContext(networkData);
    // Session monitoring also treats a VPN alone as a network anomaly.
    if (networkData.vpnDetected && !networkSignal.triggered) {
      networkSignal.triggered = true;
      networkSignal.score = 30;
      networkSignal.weight = 1.25;
      networkSignal.reason = 'VPN detected';
    }
    const behavioralSignal = evaluateBehavioralBiometrics(
      currentBiometricData,
      baseline,
    );
    const signals = [deviceSignal, networkSignal, behavioralSignal];
    const travelSignal = await this.impossibleTravel(
      context,
      networkData,
      live,
    );
    if (travelSignal) signals.push(travelSignal);
    return {
      signals,
      deviceSignal,
      networkSignal,
      behavioralSignal,
      postureData,
      networkData,
      currentBiometricData,
      travelSignal,
    };
  }

  private async impossibleTravel(
    context: ContinuousSessionContext,
    network: NetworkContextData,
    live: boolean,
  ): Promise<ContinuousRiskSignal | null> {
    const ip = network.ipAddress ?? context.ipAddress;
    if (!ip) return null;
    const { realmId, userId } = context;
    const last = await this.prisma.loginRiskAssessment.findFirst({
      where: { realmId, userId, action: { not: 'BLOCK' } },
      orderBy: { createdAt: 'desc' },
      select: { ipAddress: true, createdAt: true },
    });
    if (!last?.ipAddress || last.ipAddress === ip) return null;
    const current =
      network.latitude != null && network.longitude != null
        ? { lat: network.latitude, lon: network.longitude }
        : live
          ? await this.travel.lookupCoords(ip)
          : null;
    if (!current) return null;
    const previous = await this.prisma.networkContextRecord.findFirst({
      where: {
        userId,
        realmId,
        ipAddress: last.ipAddress,
        geoLatitude: { not: null },
        geoLongitude: { not: null },
      },
      orderBy: { capturedAt: 'desc' },
      select: { geoLatitude: true, geoLongitude: true },
    });
    const origin =
      previous?.geoLatitude != null && previous.geoLongitude != null
        ? { lat: previous.geoLatitude, lon: previous.geoLongitude }
        : live
          ? await this.travel.lookupCoords(last.ipAddress)
          : null;
    if (!origin) return null;
    const distance = haversineDistance(
      [origin.lat, origin.lon],
      [current.lat, current.lon],
    );
    // Keep the manual evaluator's one-minute minimum for geo-IP noise.
    const elapsed = context.timestamp.getTime() - last.createdAt.getTime();
    if (distance / Math.max(elapsed / 3_600_000, 1 / 60) <= 500) return null;
    return {
      name: 'impossible_travel',
      score: 40,
      weight: 2,
      reason: `Impossible travel detected: ${Math.round(distance)} km at abnormal speed`,
      triggered: true,
    };
  }

  private async getActivePolicies(realmId: string, clientId?: string | null) {
    return this.prisma.continuousRiskPolicy.findMany({
      where: {
        realmId,
        enabled: true,
        OR: [{ clientId: clientId ?? null }, { clientId: null }],
      },
      orderBy: { priority: 'desc' },
    });
  }

  private evaluatePolicies(
    signals: ContinuousRiskSignal[],
    policies: {
      id: string;
      name: string;
      conditions: unknown;
      action: string;
      riskScoreContribution: number;
      cooldownSeconds: number;
    }[],
    lastEvaluatedAt: Date | null,
    now: Date,
  ): PolicyEvaluationResult[] {
    const results: PolicyEvaluationResult[] = [];
    const triggered = triggeredSignals(signals);

    for (const policy of policies) {
      // Check cooldown
      if (lastEvaluatedAt) {
        const cooldownMs = policy.cooldownSeconds * 1000;
        const elapsed = now.getTime() - lastEvaluatedAt.getTime();
        if (elapsed < cooldownMs) {
          results.push({
            policyId: policy.id,
            policyName: policy.name,
            fired: false,
            action: policy.action,
            riskScoreContribution: 0,
          });
          continue;
        }
      }

      const fired =
        evaluateCondition(policy.conditions, triggered)?.matched === true;

      results.push({
        policyId: policy.id,
        policyName: policy.name,
        fired,
        action: policy.action,
        riskScoreContribution: fired
          ? Math.max(0, policy.riskScoreContribution)
          : 0,
        reason: fired ? `Policy ${policy.name} triggered` : undefined,
      });
    }

    return results;
  }

  private scoreToRiskLevel(
    score: number,
  ): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
    if (score >= 80) return 'CRITICAL';
    if (score >= 60) return 'HIGH';
    if (score >= 30) return 'MEDIUM';
    return 'LOW';
  }

  private calculateTrustScore(
    currentTrust: number,
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
    lastEvaluatedAt: Date,
    now: Date,
  ): number {
    // Decay based on time elapsed
    const hoursSinceLastEval =
      (now.getTime() - lastEvaluatedAt.getTime()) / (1000 * 60 * 60);

    // Base decay rate: 5% per hour
    const decay = Math.min(hoursSinceLastEval * 0.05, 0.5);

    // Risk level affects trust adjustment
    let riskAdjustment: number;
    if (riskLevel === 'CRITICAL') riskAdjustment = -30;
    else if (riskLevel === 'HIGH') riskAdjustment = -15;
    else if (riskLevel === 'MEDIUM') riskAdjustment = -5;
    else riskAdjustment = 2; // Small boost for LOW

    const newTrust = currentTrust * (1 - decay) + riskAdjustment;
    return Math.max(0, Math.min(100, Math.round(newTrust)));
  }

  private calculateNextEvaluation(
    action: ContinuousRiskAction,
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
    evaluatedAt: Date,
  ): Date {
    // Determine next evaluation interval based on action and risk level
    let intervalMinutes = 60; // default 1 hour

    if (action === 'TERMINATE') {
      intervalMinutes = 5;
    } else if (action === 'STEP_UP') {
      intervalMinutes = 15;
    } else if (riskLevel === 'CRITICAL') {
      intervalMinutes = 10;
    } else if (riskLevel === 'HIGH') {
      intervalMinutes = 30;
    } else if (riskLevel === 'MEDIUM') {
      intervalMinutes = 45;
    }

    return new Date(evaluatedAt.getTime() + intervalMinutes * 60 * 1000);
  }
}
