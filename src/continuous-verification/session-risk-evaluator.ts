import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ContinuousRiskAssessmentService } from './continuous-risk.service.js';
import type {
  ContinuousRiskSignal,
  ContinuousRiskAction,
} from './continuous-risk-signals.js';

// ─── Public API types ─────────────────────────────────────────────────────────

export interface SessionEvaluationJob {
  sessionId: string;
  userId: string;
  realmId: string;
  clientId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceFingerprint?: string | null;
  trigger: 'SCHEDULED' | 'EVENT' | 'MANUAL';
  reason?: string;
}

export interface SessionRiskEvaluationResult {
  sessionId: string;
  userId: string;
  riskScore: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  trustScore: number;
  signals: ContinuousRiskSignal[];
  action: ContinuousRiskAction;
  deviceCompliance: boolean;
  networkRisk: boolean;
  behavioralAnomaly: boolean;
  evaluatedAt: Date;
  nextEvaluationAt: Date | null;
}

/** What an evaluation reads of a session. */
const SESSION_FOR_EVALUATION = {
  id: true,
  userId: true,
  realmId: true,
  clientId: true,
  ipAddress: true,
  userAgent: true,
  user: { select: { realmId: true } },
} satisfies Prisma.SessionSelect;

/** The user's realm also covers sessions created before realmId was recorded. */
function sessionRealmId(session: {
  realmId: string;
  user?: { realmId: string } | null;
}): string {
  return session.user?.realmId ?? session.realmId;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class SessionRiskEvaluator {
  private readonly logger = new Logger(SessionRiskEvaluator.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly continuousRiskService: ContinuousRiskAssessmentService,
  ) {}

  async evaluateSession(
    job: SessionEvaluationJob,
  ): Promise<SessionRiskEvaluationResult> {
    const { trigger, reason, ...context } = job;
    const evaluatedAt = new Date();
    const result = await this.continuousRiskService.assessContinuousRisk(
      { ...context, timestamp: evaluatedAt },
      trigger === 'EVENT' ? 'EVENT_DRIVEN' : trigger,
      reason,
    );
    return {
      sessionId: job.sessionId,
      userId: job.userId,
      riskScore: result.riskScore,
      riskLevel: result.riskLevel,
      trustScore: result.trustScore,
      signals: result.signals,
      action: result.action,
      deviceCompliance: !result.devicePostureSignal.triggered,
      networkRisk: result.networkContextSignal.triggered,
      behavioralAnomaly: result.behavioralSignal.triggered,
      evaluatedAt,
      nextEvaluationAt: result.nextEvaluationAt,
    };
  }

  /**
   * Evaluates risk for multiple sessions in batch.
   * Returns statistics about the batch evaluation.
   */
  async evaluateSessionsBatch(
    sessionIds: string[],
    trigger: 'SCHEDULED' | 'EVENT' | 'MANUAL' = 'SCHEDULED',
    reason?: string,
  ): Promise<{ total: number; evaluated: number; errors: number }> {
    let evaluated = 0;
    let errors = 0;

    this.logger.debug(
      `Starting batch session evaluation for ${sessionIds.length} session(s)`,
    );

    for (const sessionId of sessionIds) {
      try {
        // Fetch session details
        const session = await this.prisma.session.findUnique({
          where: { id: sessionId },
          select: SESSION_FOR_EVALUATION,
        });

        if (!session) {
          this.logger.debug(`Session not found: ${sessionId}`);
          continue;
        }

        const job: SessionEvaluationJob = {
          sessionId: session.id,
          userId: session.userId,
          realmId: sessionRealmId(session),
          clientId: session.clientId,
          ipAddress: session.ipAddress,
          userAgent: session.userAgent,
          deviceFingerprint: null,
          trigger,
          reason,
        };

        await this.evaluateSession(job);
        evaluated++;
      } catch (error) {
        errors++;
        this.logger.warn(
          `Failed to evaluate session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    this.logger.debug(
      `Batch session evaluation complete: ${evaluated} evaluated, ${errors} errors`,
    );

    return { total: sessionIds.length, evaluated, errors };
  }

  /**
   * Immediately evaluates a session and returns the result.
   * Use this for event-driven evaluation (e.g., after login).
   */
  async evaluateSessionNow(
    sessionId: string,
    reason?: string,
    trigger: SessionEvaluationJob['trigger'] = 'EVENT',
  ): Promise<SessionRiskEvaluationResult> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: SESSION_FOR_EVALUATION,
    });

    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const job: SessionEvaluationJob = {
      sessionId: session.id,
      userId: session.userId,
      realmId: sessionRealmId(session),
      clientId: session.clientId,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      deviceFingerprint: null,
      trigger,
      reason,
    };

    return this.evaluateSession(job);
  }
}
