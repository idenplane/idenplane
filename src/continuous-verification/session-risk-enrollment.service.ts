import { Injectable, Logger } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { NetworkContextService } from './network-context.service.js';

/** A session that was just written, as continuous verification needs it. */
export interface EnrolledSession {
  id: string;
  userId: string;
  /** The OAuth `client_id` the session was issued to. */
  clientId?: string | null;
  ipAddress?: string | null;
}

/**
 * Puts a new session under continuous verification.
 *
 * The scheduler (ContinuousVerificationScheduler) re-evaluates only sessions
 * that have a SessionRiskProfile, and nothing created one at sign-in, so it
 * never had anything to evaluate. AuthService.issueTokens calls this once
 * the session is written: it is the one place every sign-in (password,
 * second factor, passkey, magic link, external identity provider, device
 * code) gets its OAuth session, the session a profile belongs to.
 *
 * It applies where the realm has adaptive authentication on
 * (`adaptiveAuthEnabled`): continuous verification has no switch of its
 * own, and that switch already turns on the login-time risk scoring whose
 * thresholds (`riskThresholdStepUp`, `riskThresholdBlock`) it shares.
 */
@Injectable()
export class SessionRiskEnrollment {
  private readonly logger = new Logger(SessionRiskEnrollment.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly networkContext: NetworkContextService,
  ) {}

  /**
   * Creates the session's risk profile, due for evaluation at the
   * scheduler's next run, and captures its network context, which the
   * scheduled evaluations then reuse.
   *
   * Never throws: a sign-in must not fail because its monitoring could not
   * start. A failure is logged and the session is simply not monitored.
   */
  async enroll(
    realm: Pick<Realm, 'id' | 'adaptiveAuthEnabled'>,
    session: EnrolledSession,
  ): Promise<void> {
    if (!realm.adaptiveAuthEnabled) return;
    try {
      // The profile first: without it the scheduler never looks at the
      // session, whatever happens to the network lookup below.
      // nextEvaluationAt stays null, which the scheduler treats as due.
      await this.prisma.sessionRiskProfile.create({
        data: {
          sessionId: session.id,
          realmId: realm.id,
          userId: session.userId,
          clientId: session.clientId ?? null,
        },
      });
      if (session.ipAddress) {
        await this.networkContext.captureNetworkContext(
          session.id,
          realm.id,
          session.userId,
          session.ipAddress,
        );
      }
    } catch (err) {
      // E.g. the session already ended (evicted by a newer sign-in at the
      // session cap): its profile has nothing left to watch.
      this.logger.warn(
        `Could not start continuous verification of session ${session.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
