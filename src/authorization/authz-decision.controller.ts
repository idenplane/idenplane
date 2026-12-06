import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { decodeJwt } from 'jose';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RateLimitGuard, RateLimitBy } from '../rate-limit/rate-limit.guard.js';
import {
  ClientAuthenticator,
  ClientAuthError,
} from '../client-auth/client-authenticator.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { TokensService } from '../tokens/tokens.service.js';
import { mayIntrospect } from '../tokens/tokens.controller.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { DecisionRequestDto } from './authorization.dto.js';
import {
  AuthzDecisionService,
  type DecisionQuestion,
} from './authz-decision.service.js';
import type { DecisionOutcome } from './policy-enforcement.js';

/** The answer for a token that cannot name a subject here. */
function invalidSubjectToken(): BadRequestException {
  return new BadRequestException({
    error: 'invalid_token',
    error_description:
      'subject_token is not an active access token of this realm for this client',
  });
}

/**
 * The decision API (the policy decision point for applications): an
 * application asks whether the user whose access token it holds may do an
 * action on a resource, and gets PERMIT, DENY or NOT_APPLICABLE with the ids
 * of the policies that decided.
 *
 * Like Keycloak's `response_mode=decision`, but with a body of its own: the
 * subject is built by the server from the user (attributes, roles, groups,
 * organizations, and the token's claims); the caller supplies only the
 * resource, the action and the environment.
 */
@ApiTags('Authorization decisions')
@Controller('realms/:realmName/authz')
@SkipThrottle()
@UseGuards(RealmGuard, RateLimitGuard)
@RateLimitBy('ip', 'client')
@Public()
export class AuthzDecisionController {
  constructor(
    private readonly clientAuthenticator: ClientAuthenticator,
    private readonly clientCertificates: ClientCertificateSource,
    private readonly tokens: TokensService,
    private readonly decisions: AuthzDecisionService,
    private readonly events: EventsService,
  ) {}

  @Post('decision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Authorization decision for a user (applications)',
    description:
      "The calling client authenticates as at the token endpoint (client_secret_basic, client_secret_post, private_key_jwt or a certificate; public clients cannot ask). `subject_token` is the user's access token: active, of this realm, and issued to the calling client or meant for it (`aud`). The server builds the subject from the user and the token; the body has the action, the resource and the environment, or a batch of them in `requests`. The answer is `{ decision, policies }`, or `{ results: [...] }` for a batch, where `decision` is PERMIT, DENY or NOT_APPLICABLE (no policy matched).",
  })
  @ApiResponse({
    status: 200,
    description:
      '{ "decision": "PERMIT", "policies": ["<policy id>"] }, or { "results": [ ... ] } for a batch',
  })
  @ApiResponse({
    status: 400,
    description:
      'invalid_request (no action and no requests, both, or an unknown field such as subject) or invalid_token (subject_token is not usable here)',
  })
  @ApiResponse({
    status: 401,
    description: 'invalid_client: client authentication failed',
  })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  async decision(
    @CurrentRealm() realm: Realm,
    @Body() body: DecisionRequestDto,
    @Req() req: Request,
  ): Promise<DecisionOutcome | { results: DecisionOutcome[] }> {
    const caller = await this.clientAuthenticator.authenticate({
      realm,
      body: body as unknown as Record<string, unknown>,
      authorization: req.headers['authorization'],
      clientCert: this.clientCertificates.fromRequest(req),
    });
    if (caller.method === 'none') {
      // A public client proves nothing about itself; decisions are for
      // applications that can keep a credential.
      throw new ClientAuthError('unsupported_method', {
        detail: 'decision requests need client authentication',
      });
    }

    const single = body.action !== undefined;
    if (single === (body.requests !== undefined)) {
      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Send either action or requests',
      });
    }
    if (
      !single &&
      (body.resource !== undefined || body.environment !== undefined)
    ) {
      throw new BadRequestException({
        error: 'invalid_request',
        error_description:
          'With requests, put resource and environment in each request',
      });
    }
    const questions: DecisionQuestion[] = single
      ? [
          {
            action: body.action as string,
            resource: body.resource,
            environment: body.environment,
          },
        ]
      : (body.requests ?? []).map((r) => ({
          action: r.action,
          resource: r.resource,
          environment: r.environment,
        }));

    // The subject: an active access token of this realm (a token of another
    // realm has none of its keys, so it is inactive here), for this client.
    const introspection = await this.tokens.introspect(
      realm,
      body.subject_token,
    );
    if (
      !introspection.active ||
      // A refresh token (RFC 7662 token_type) is not a subject token.
      ('token_type' in introspection &&
        introspection.token_type === 'refresh_token') ||
      !mayIntrospect(introspection, caller) ||
      typeof introspection.sub !== 'string'
    ) {
      throw invalidSubjectToken();
    }
    const claims = decodeJwt(body.subject_token) as Record<string, unknown>;

    const answer = await this.decisions.decideForUser(
      realm,
      introspection.sub,
      questions,
      { clientId: caller.clientId, claims },
    );
    // A client's own token (no user), or a user since disabled or deleted.
    if (!answer) throw invalidSubjectToken();

    await this.events.recordLoginEvent({
      realmId: realm.id,
      userId: introspection.sub,
      type: LoginEventType.AUTHZ_DECISION,
      clientId: caller.clientId,
      ipAddress: resolveClientIp(req),
      details: {
        decisions: questions.map((q, i) => ({
          action: q.action,
          ...(q.resource?.type ? { resourceType: q.resource.type } : {}),
          ...(q.resource?.id ? { resourceId: q.resource.id } : {}),
          decision: answer.results[i].decision,
          policies: answer.results[i].policies,
        })),
      },
    });

    return single ? answer.results[0] : { results: answer.results };
  }
}
