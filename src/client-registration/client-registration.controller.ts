import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import {
  ClientRegistrationService,
  type RegistrationRequest,
} from './client-registration.service.js';
import { RegistrationError } from './client-registration-policy.js';
import { registrationRateLimit } from './registration-rate-limit.js';

/**
 * Dynamic client registration (RFC 7591) and the client configuration
 * endpoint (RFC 7592), at Keycloak's path so its client libraries and tools
 * work unchanged. Off unless the realm turns it on; discovery then publishes
 * `registration_endpoint`. Rate-limited per IP
 * (CLIENT_REGISTRATION_RATE_LIMIT per minute, default 20).
 */
@ApiTags('Client Registration')
@Controller('realms/:realmName/clients-registrations/openid-connect')
@UseGuards(RealmGuard)
@Public()
@Throttle({ default: { limit: () => registrationRateLimit(), ttl: 60_000 } })
export class ClientRegistrationController {
  constructor(private readonly registration: ClientRegistrationService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Register a client (RFC 7591)',
    description:
      'Needs an initial access token (`Authorization: Bearer`) unless the realm allows open registration. The realm’s registration policy limits the grant types, redirect URI hosts, scopes and token endpoint auth methods. The response carries the client secret (secret methods) and a registration access token, both shown only once.',
  })
  @ApiResponse({ status: 201, description: 'Client registered' })
  @ApiResponse({
    status: 400,
    description: 'invalid_client_metadata or invalid_redirect_uri',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  @ApiResponse({ status: 403, description: 'Registration is off' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  async register(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.answer(res, 201, () =>
      this.registration.register(realm, body, this.context(req)),
    );
  }

  @Get(':clientId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Read a registered client (RFC 7592)',
    description: 'Needs the client’s registration access token.',
  })
  @ApiResponse({ status: 200, description: 'The registration' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  async read(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.answer(res, 200, () =>
      this.registration.read(realm, clientId, this.context(req)),
    );
  }

  @Put(':clientId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update a registered client (RFC 7592)',
    description:
      'Replaces the registration with the request’s metadata (with `client_id`); left-out fields return to their defaults. Answers with a new registration access token: the one sent stops working.',
  })
  @ApiResponse({ status: 200, description: 'Updated registration' })
  @ApiResponse({ status: 400, description: 'invalid_client_metadata' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  async update(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.answer(res, 200, () =>
      this.registration.update(realm, clientId, body, this.context(req)),
    );
  }

  @Delete(':clientId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a registered client (RFC 7592)' })
  @ApiResponse({ status: 204, description: 'Client deleted' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  async remove(
    @CurrentRealm() realm: Realm,
    @Param('clientId') clientId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.answer(res, 204, () =>
      this.registration.remove(realm, clientId, this.context(req)),
    );
  }

  private context(req: Request): RegistrationRequest {
    return {
      authorization: req.headers['authorization'],
      ip: resolveClientIp(req),
    };
  }

  /**
   * Sends the result, never cached (RFC 7591 §3.2.1), or an RFC 7591 §3.2.2
   * error. A token error is a 401 with a Bearer challenge (RFC 6750 §3).
   */
  private async answer(
    res: Response,
    status: number,
    run: () => Promise<unknown>,
  ): Promise<void> {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    try {
      const body = await run();
      if (body === undefined) {
        res.status(status).end();
      } else {
        res.status(status).json(body);
      }
    } catch (err) {
      if (!(err instanceof RegistrationError)) throw err;
      if (err.status === 401) {
        res.set(
          'WWW-Authenticate',
          `Bearer error="${err.code}", error_description="${err.description.replace(/"/g, "'")}"`,
        );
      }
      res
        .status(err.status)
        .json({ error: err.code, error_description: err.description });
    }
  }
}
