import { Injectable, Logger } from '@nestjs/common';
import type { Client, Realm } from '@prisma/client';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { AuthzDecisionService } from './authz-decision.service.js';
import {
  enforcementAllows,
  enforcementEnabled,
  TOKEN_ISSUANCE_ACTION,
  type DecisionOutcome,
} from './policy-enforcement.js';

export interface ClientAccessResult extends DecisionOutcome {
  allowed: boolean;
}

const NOT_CHECKED: ClientAccessResult = {
  allowed: true,
  decision: 'NOT_APPLICABLE',
  policies: [],
};

/**
 * The opt-in authorization check at token issuance: a client whose
 * `policyEnforcementMode` is PERMISSIVE or ENFORCING gets an authorization
 * code or tokens for a user only when the realm's policies allow it (see
 * `enforcementAllows`). The question asked is action `token` on resource
 * `{ type: 'client', id: <clientId> }`, as that client: the realm's global
 * policies and the ones scoped to the client apply.
 *
 * A client with DISABLED (every client unless an admin changes it) is not
 * checked, and nothing is read.
 */
@Injectable()
export class ClientAccessPolicyService {
  private readonly logger = new Logger(ClientAccessPolicyService.name);

  constructor(
    private readonly decisions: AuthzDecisionService,
    private readonly events: EventsService,
  ) {}

  async check(
    realm: Pick<Realm, 'id' | 'name'>,
    client: Pick<Client, 'clientId'> & { policyEnforcementMode?: string },
    userId: string,
    /** Where the check runs, for the audit event. */
    via: 'authorize' | 'token',
  ): Promise<ClientAccessResult> {
    const mode = client.policyEnforcementMode;
    if (!enforcementEnabled(mode)) return NOT_CHECKED;

    const outcome = await this.decisions.decideForUser(
      realm,
      userId,
      [
        {
          action: TOKEN_ISSUANCE_ACTION,
          resource: { type: 'client', id: client.clientId },
        },
      ],
      { clientId: client.clientId },
    );
    // No such enabled user in this realm: nothing to issue for.
    const result = outcome?.results[0] ?? { decision: 'DENY', policies: [] };
    const allowed =
      outcome !== null && enforcementAllows(mode, result.decision);

    if (!allowed) {
      this.logger.log(
        `Authorization policy refused client "${client.clientId}" in realm ` +
          `"${realm.name}" for user ${userId} at the ${via} endpoint ` +
          `(${mode}: ${result.decision})`,
      );
      await this.events.recordLoginEvent({
        realmId: realm.id,
        userId,
        type: LoginEventType.AUTHZ_DENIED,
        clientId: client.clientId,
        error: 'access_denied',
        details: {
          via,
          mode,
          decision: result.decision,
          policies: result.policies,
        },
      });
    }
    return { allowed, ...result };
  }
}
