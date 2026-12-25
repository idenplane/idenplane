import { Injectable } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from './authorization.service.js';
import {
  SubjectAttributesService,
  type DecisionSubject,
} from './subject-attributes.js';
import type { DecisionOutcome } from './policy-enforcement.js';
import type {
  PolicyEnvironment,
  PolicyResource,
  PolicyEvaluationRequest,
} from './policy-engine.js';

/** One question about a user: may they do `action` on `resource`? */
export interface DecisionQuestion {
  action: string;
  resource?: PolicyResource;
  environment?: PolicyEnvironment & { attributes?: Record<string, unknown> };
}

export interface UserDecisions {
  subject: DecisionSubject;
  results: (DecisionOutcome & { reason?: string })[];
}

/**
 * The evaluation request for one question. The subject is the one the
 * server built; nothing of the question can reach it, since the question has
 * no subject and the request is assembled here field by field.
 */
export function decisionRequest(
  subject: DecisionSubject,
  question: DecisionQuestion,
  clientId: string | undefined,
  now: Date,
): PolicyEvaluationRequest {
  return {
    subject,
    resource: question.resource ?? {},
    action: question.action,
    environment: {
      ...(question.environment ?? {}),
      time: question.environment?.time ?? now.toISOString(),
    },
    clientId,
  };
}

/**
 * Decisions about a realm's user, with the subject built by the server
 * (attributes, roles, groups, organizations, and the token's claims when
 * there is one). Shared by the decision API, the admin test endpoint and
 * the token-issuance check.
 */
@Injectable()
export class AuthzDecisionService {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly subjects: SubjectAttributesService,
    private readonly prisma: PrismaService,
  ) {}

  /** The id of the realm's user with this id or username, or null. */
  async findUserId(
    realmId: string,
    idOrUsername: string,
  ): Promise<string | null> {
    const user = await this.prisma.user.findFirst({
      where: {
        realmId,
        OR: [{ id: idOrUsername }, { username: idOrUsername }],
      },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  /**
   * The decisions for user `userId` of `realm`, one per question, in order,
   * or null when the realm has no such enabled user. `clientId` is the
   * client asking: its client-scoped policies apply as well as the global
   * ones.
   */
  async decideForUser(
    realm: Pick<Realm, 'id' | 'name'>,
    userId: string,
    questions: DecisionQuestion[],
    options: {
      clientId?: string;
      claims?: Record<string, unknown>;
      /** Only the admin test may disclose policy names. */
      includeReason?: boolean;
    } = {},
  ): Promise<UserDecisions | null> {
    const subject = await this.subjects.forUser(
      realm.id,
      userId,
      options.claims,
    );
    if (!subject) return null;
    const now = new Date();
    const results: UserDecisions['results'] = [];
    for (const question of questions) {
      const { decision, policies, evaluation } =
        await this.authorization.decide(
          realm,
          decisionRequest(subject, question, options.clientId, now),
        );
      const result: UserDecisions['results'][number] = { decision, policies };
      if (options.includeReason) {
        // The two-valued evaluator calls a non-match a default deny.
        result.reason =
          decision === 'NOT_APPLICABLE'
            ? 'No matching policy'
            : evaluation.reason;
      }
      results.push(result);
    }
    return { subject, results };
  }
}
