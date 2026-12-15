import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AdminScope } from '../common/decorators/admin-access.decorator.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import {
  isSuperAdmin,
  MASTER_REALM,
  type AdminPrincipal,
} from '../admin-rbac/admin-access-policy.js';
import { remoteEnabled, MCP_REGISTRATIONS } from '../mcp/mcp-config.js';
import { ConsentService } from '../consent/consent.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { EventsService } from '../events/events.service.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CacheService } from '../cache/cache.service.js';

type AdminRequest = Request & { adminPrincipal: AdminPrincipal };

@ApiTags('Connected AI apps')
@ApiBearerAuth()
@Controller('admin')
export class ConnectedAppsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: ConsentService,
    private readonly sessions: SessionsService,
    private readonly events: EventsService,
    private readonly cache: CacheService,
  ) {}

  @Get('auth/connected-apps')
  @AdminScope('self')
  @ApiOperation({ summary: 'My connected AI apps' })
  mine(@Req() req: AdminRequest) {
    return this.list(this.userId(req));
  }

  @Delete('auth/connected-apps/:clientId')
  @AdminScope('self')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke my consent and sessions for an AI app' })
  revokeMine(@Req() req: AdminRequest, @Param('clientId') id: string) {
    return this.revoke(req, id, this.userId(req));
  }

  @Get('mcp/connections')
  @AdminScope('global')
  @ApiOperation({
    summary: 'List registered AI apps and the admins who approved them',
  })
  all(@Req() req: AdminRequest) {
    // Scoped API keys can have admin-accounts permissions without a role.
    if (!isSuperAdmin(req.adminPrincipal)) throw new ForbiddenException();
    return this.list();
  }

  @Delete('mcp/connections/:clientId')
  @AdminScope('global')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove an AI app and revoke it for every admin' })
  remove(@Req() req: AdminRequest, @Param('clientId') id: string) {
    if (!isSuperAdmin(req.adminPrincipal)) throw new ForbiddenException();
    return this.revoke(req, id);
  }

  private userId(req: AdminRequest) {
    if (req.adminPrincipal.kind !== 'user') throw new ForbiddenException();
    return req.adminPrincipal.userId;
  }

  private async master() {
    if (!remoteEnabled()) throw new NotFoundException();
    return this.prisma.realm.findUniqueOrThrow({
      where: { name: MASTER_REALM },
      select: { id: true, name: true },
    });
  }

  private async list(userId?: string) {
    const realm = await this.master();
    const clients = await this.prisma.client.findMany({
      where: {
        realmId: realm.id,
        ...MCP_REGISTRATIONS,
        ...(userId && { consents: { some: { userId } } }),
      },
      select: {
        clientId: true,
        name: true,
        redirectUris: true,
        consents: {
          where: { userId },
          select: {
            userId: true,
            user: { select: { username: true } },
            scopes: true,
            updatedAt: true,
          },
        },
        consentHistory: {
          where: { userId },
          orderBy: { createdAt: 'desc' },
          distinct: ['clientId', 'userId'],
          select: { userId: true, metadata: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Both code redemption and each rotation write a new refresh token.
    const sessions = await this.prisma.session.findMany({
      where: {
        realmId: realm.id,
        userId,
        clientId: { in: clients.map((c) => c.clientId) },
      },
      select: {
        clientId: true,
        userId: true,
        createdAt: true,
        refreshTokens: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { createdAt: true },
        },
      },
    });
    const lastUsed = new Map<string, Date>();
    for (const session of sessions) {
      const key = `${session.clientId}/${session.userId}`;
      const date = session.refreshTokens[0]?.createdAt ?? session.createdAt;
      const prev = lastUsed.get(key);
      if (!prev || prev < date) lastUsed.set(key, date);
    }
    return clients.flatMap((client) => {
      // Show unused registrations to a super-admin too, to free capacity.
      const rows: ((typeof client.consents)[number] | null)[] = client.consents
        .length
        ? client.consents
        : [null];
      return rows.map((consent) => {
        const meta = client.consentHistory.find(
          (h) => h.userId === consent?.userId,
        )?.metadata;
        const host =
          meta && typeof meta === 'object' && !Array.isArray(meta)
            ? meta['redirectHost']
            : null;
        return {
          clientId: client.clientId,
          name: client.name || client.clientId,
          redirectHost:
            typeof host === 'string'
              ? host
              : client.redirectUris
                  .map((uri) => URL.parse(uri)?.host)
                  .filter(Boolean)
                  .join(', '),
          userId: consent?.userId ?? null,
          username: consent?.user.username ?? null,
          scope: consent?.scopes.join(' ') ?? '',
          consentedAt: consent?.updatedAt ?? null,
          lastUsed:
            lastUsed.get(`${client.clientId}/${consent?.userId}`) ?? null,
        };
      });
    });
  }

  private async revoke(req: AdminRequest, clientId: string, userId?: string) {
    const realm = await this.master();
    const client = await this.prisma.client.findFirst({
      where: {
        realmId: realm.id,
        clientId,
        ...MCP_REGISTRATIONS,
        ...(userId && { consents: { some: { userId } } }),
      },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('AI app not found');
    const ipAddress = resolveClientIp(req);
    if (userId) {
      await this.consents.revokeConsent(realm.id, userId, client.id, {
        ipAddress,
      });
      await this.prisma.authorizationCode.deleteMany({
        where: { clientId: client.id, userId },
      });
      await this.sessions.revokeUserClientSessions(realm, userId, clientId);
    } else {
      // Client deletion cascades to consents and codes. Sessions reference
      // the public client_id, so delete those (and their tokens) explicitly.
      await this.prisma.$transaction([
        this.prisma.client.delete({ where: { id: client.id } }),
        this.prisma.session.deleteMany({
          where: { realmId: realm.id, clientId },
        }),
      ]);
      await this.cache.invalidateClientCache(`${realm.id}:${clientId}`);
    }
    await this.events.recordAdminEvent({
      realmId: realm.id,
      adminUserId: req.adminPrincipal.userId,
      ipAddress,
      operationType: OperationType.DELETE,
      resourceType: ResourceType.CLIENT,
      always: true,
      resourcePath: userId
        ? `auth/connected-apps/${clientId}`
        : `mcp/connections/${clientId}`,
    });
  }
}
