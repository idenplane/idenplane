/**
 * SCIM Authentication Guard
 * Validates Bearer tokens for SCIM API requests
 * RFC 7644 Section 2.2
 */

import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpCode,
  Injectable,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiResponse, ApiSecurity } from '@nestjs/swagger';
import { createHash } from 'crypto';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  effectiveScimScopes,
  requireScimAccess,
  requiredScope,
  type ScimAction,
} from '../scim-access.js';
import type { ScimRealmRef } from '../types/scim.types.js';

export interface ScimRequest extends Request {
  scimRealm?: ScimRealmRef;
}

const Operation = Reflector.createDecorator<ScimAction | 'bulk'>();

/** The matched handler determines access. POST .search is a read. */
export function ScimEndpoint(action: ScimAction | 'bulk', status = 200) {
  const common = [
    UseGuards(ScimAuthGuard),
    Operation(action),
    HttpCode(status),
    ApiSecurity('bearer'),
    ApiResponse({ status, description: 'Success' }),
    ApiResponse({ status: 401, description: 'Invalid token or SCIM disabled' }),
  ];
  if (action === 'bulk') return applyDecorators(...common);
  const condition =
    action === 'createUser'
      ? ' and User Autocreate'
      : action.startsWith('groups:')
        ? ' and Group Sync'
        : '';
  return applyDecorators(
    ...common,
    ApiResponse({
      status: 403,
      description: `SCIM error. Requires ${requiredScope(action)}${condition}.`,
    }),
  );
}

@Injectable()
export class ScimAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ScimRequest>();
    const realmName = request.params.realmName;
    if (typeof realmName !== 'string' || !realmName) {
      throw new UnauthorizedException('SCIM realm not resolved');
    }

    // Find realm and check SCIM is enabled
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: {
        id: true,
        name: true,
        scimEnabled: true,
        scimUserAutocreate: true,
        scimGroupSyncEnabled: true,
      },
    });

    if (!realm) {
      throw new UnauthorizedException('Realm not found');
    }

    if (!realm.scimEnabled) {
      throw new UnauthorizedException(
        'SCIM provisioning is not enabled for this realm',
      );
    }

    // Extract Bearer token
    const authHeader = request.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException(
        'Missing or invalid Authorization header',
      );
    }

    const token = authHeader.slice(7);
    if (!token || token.length < 8) {
      throw new UnauthorizedException('Invalid bearer token');
    }

    // Find and validate SCIM token
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const scimToken = await this.prisma.scimProvisioningToken.findUnique({
      where: { tokenHash },
    });

    if (!scimToken) {
      throw new UnauthorizedException('Invalid SCIM token');
    }

    if (scimToken.revoked) {
      throw new UnauthorizedException('SCIM token has been revoked');
    }

    if (scimToken.realmId !== realm.id) {
      throw new UnauthorizedException('SCIM token is not valid for this realm');
    }

    if (scimToken.expiresAt && scimToken.expiresAt < new Date()) {
      throw new UnauthorizedException('SCIM token has expired');
    }

    if (!scimToken.enabled) {
      throw new UnauthorizedException('SCIM token is disabled');
    }

    const action = this.reflector.get(Operation, context.getHandler());
    if (!action) throw new ForbiddenException('Missing SCIM operation');
    const access = {
      ...realm,
      scopes: effectiveScimScopes(scimToken.scopes),
    };
    // Bulk may mix allowed and forbidden operations. Check each at dispatch.
    if (action !== 'bulk') requireScimAccess(access, action);

    // Update token usage stats
    await this.prisma.scimProvisioningToken.update({
      where: { id: scimToken.id },
      data: {
        lastUsedAt: new Date(),
        requestCount: { increment: 1 },
      },
    });

    request.scimRealm = access;

    return true;
  }
}
