import {
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { redactAdminRepresentation } from './admin-event-redaction.js';
import { LoginEventType, OperationType, ResourceType } from './event-types.js';
import {
  delegatedActor,
  type DelegatedActor,
} from './admin-event-delegation.js';
import { findUserByLoginName } from '../login/login-identifier.js';
import { resolveAdminActorNames } from './admin-event-actors.js';
import type {
  LoginEventTypeValue,
  OperationTypeValue,
  ResourceTypeValue,
} from './event-types.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import {
  adminWebhookEvent,
  type AdminWebhookEvent,
} from '../webhooks/admin-webhook-events.js';
import { PluginManagerService } from '../plugins/plugin-manager.service.js';
import { AuditStreamsService } from './audit-streams.service.js';
import {
  AdminEventChainStore,
  adminEventJson,
  type AppendedEvent,
  type ChainVerification,
} from './admin-event-chain.js';

export interface RecordLoginEventParams {
  realmId: string;
  userId?: string;
  username?: string;
  sessionId?: string;
  type: LoginEventTypeValue;
  clientId?: string;
  ipAddress?: string;
  error?: string;
  details?: Record<string, unknown>;
}

export interface RecordAdminEventParams {
  realmId: string;
  adminUserId: string;
  /** Guard refusals happen before the interceptor establishes the actor. */
  delegation?: DelegatedActor['delegation'];
  operationType: OperationTypeValue;
  resourceType: ResourceTypeValue;
  resourcePath: string;
  representation?: Record<string, unknown>;
  ipAddress?: string;
  /**
   * Record it even when the realm has admin events turned off: for security
   * events that must always leave a trace (admin MFA changes and resets).
   */
  always?: boolean;
  /**
   * The id a successful creation returned (the admin API interceptor sets
   * it). Not stored: it names the new user or client in the webhook event.
   */
  createdId?: string;
  /**
   * More webhook events the change is sent as, besides the one its path
   * names: the members a SCIM group request added or removed. Not stored;
   * sent under the same rule (only while the realm records admin events).
   */
  webhookEvents?: AdminWebhookEvent[];
}

export interface QueryEventsParams {
  realmId: string;
  type?: string;
  userId?: string;
  clientId?: string;
  dateFrom?: Date;
  dateTo?: Date;
  first?: number;
  max?: number;
}

export interface QueryAdminEventsParams {
  realmId: string;
  operationType?: string;
  resourceType?: string;
  dateFrom?: Date;
  dateTo?: Date;
  first?: number;
  max?: number;
}

@Injectable()
export class EventsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EventsService.name);

  // Where a recorded event goes besides the database. Resolved once the
  // application is up rather than injected: these were constructor
  // parameters typed with `import type`, which leaves no class for Nest to
  // inject, so all three were always undefined and no event ever reached a
  // webhook, a plugin or an audit stream.
  private webhooksService?: WebhooksService;
  private pluginManager?: PluginManagerService;
  private auditStreams?: AuditStreamsService;
  /** Admin events are hash-chained per realm (admin-event-chain.ts). */
  private readonly chain: AdminEventChainStore;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    this.chain = new AdminEventChainStore(prisma);
  }

  onApplicationBootstrap(): void {
    this.webhooksService = this.resolve(WebhooksService);
    this.pluginManager = this.resolve(PluginManagerService);
    this.auditStreams = this.resolve(AuditStreamsService);
  }

  private resolve<T>(type: new (...args: never[]) => T): T | undefined {
    try {
      return this.moduleRef?.get(type, { strict: false });
    } catch {
      this.logger.warn(
        `${type.name} is not available: its events are not sent`,
      );
      return undefined;
    }
  }

  async recordLoginEvent(params: RecordLoginEventParams): Promise<void> {
    const realm = await this.prisma.realm
      .findUnique({
        where: { id: params.realmId },
        select: { eventsEnabled: true },
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Failed to check whether to record login event: ${(err as Error).message}`,
        );
        return null;
      });
    if (!realm?.eventsEnabled) return;

    let { userId, details } = params;
    try {
      if (params.type === LoginEventType.LOGIN_ERROR) {
        const submitted =
          typeof params.username === 'string' ? params.username : '';
        details = {
          ...details,
          username: Array.from(submitted.trim()).slice(0, 255).join(''),
        };
        if (!userId && submitted) {
          try {
            userId = (
              await findUserByLoginName(this.prisma, params.realmId, submitted)
            )?.id;
          } catch (err) {
            this.logger.warn(
              `Failed to look up login event user: ${(err as Error).message}`,
            );
          }
        }
      }
      await this.prisma.loginEvent.create({
        data: {
          realmId: params.realmId,
          userId:
            userId ??
            (params.type === LoginEventType.LOGIN_ERROR ? null : undefined),
          sessionId: params.sessionId,
          type: params.type,
          clientId: params.clientId,
          ipAddress: params.ipAddress,
          error: params.error,
          details:
            details !== undefined
              ? (details as Prisma.InputJsonValue)
              : undefined,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record login event: ${(err as Error).message}`,
      );
    }

    // Dispatch webhook event (non-blocking, best-effort)
    void this.webhooksService?.dispatchEvent({
      realmId: params.realmId,
      eventType: `user.${params.type.toLowerCase()}`,
      payload: {
        userId,
        sessionId: params.sessionId,
        clientId: params.clientId,
        ipAddress: params.ipAddress,
        error: params.error,
        details,
      },
    });

    // Send to the realm's audit log streams (non-blocking, best-effort)
    this.auditStreams?.dispatchToStreams(
      params.realmId,
      `user.${params.type.toLowerCase()}`,
      {
        category: 'login',
        type: params.type,
        userId,
        sessionId: params.sessionId,
        clientId: params.clientId,
        ipAddress: params.ipAddress,
        error: params.error,
        details,
      },
    );

    // Dispatch to event-listener plugins (non-blocking, best-effort)
    void this.pluginManager?.dispatchEvent({
      type: `user.${params.type.toLowerCase()}`,
      realmId: params.realmId,
      userId,
      sessionId: params.sessionId,
      clientId: params.clientId,
      ipAddress: params.ipAddress,
      error: params.error,
      details,
    });
  }

  /**
   * The admin webhook events (user.*, group.*) of changes made outside the
   * admin API, such as an LDAP sync's, with the payload an admin API change
   * has: under the same rule (only while the realm records admin events),
   * queued in the webhook outbox in batches. Nothing is recorded as an
   * admin event: the caller audits the operation as a whole.
   */
  async dispatchAdminWebhookEvents(
    realmId: string,
    events: Array<
      AdminWebhookEvent & {
        operationType: RecordAdminEventParams['operationType'];
        representation?: Record<string, unknown>;
      }
    >,
    source: Pick<
      RecordAdminEventParams,
      'adminUserId' | 'resourceType' | 'resourcePath'
    >,
  ): Promise<void> {
    if (!events.length || !this.webhooksService) return;
    const realm = await this.prisma.realm.findUnique({
      where: { id: realmId },
      select: { adminEventsEnabled: true },
    });
    if (!realm?.adminEventsEnabled) return;
    await this.webhooksService.dispatchEvents(
      realmId,
      events.map((e) => ({
        eventType: e.eventType,
        payload: {
          ...e.ids,
          adminUserId: source.adminUserId,
          operationType: e.operationType,
          resourceType: source.resourceType,
          resourcePath: source.resourcePath,
          ...(e.representation ? { representation: e.representation } : {}),
        },
      })),
    );
  }

  /** Like a refused scoped key, a refused delegation is a master event. */
  async recordDelegatedDenial(
    actor: DelegatedActor,
    detail: { method: string; path: string; reason: string; ipAddress: string },
  ): Promise<void> {
    const master = await this.prisma.realm.findUnique({
      where: { name: 'master' },
      select: { id: true },
    });
    if (!master) return;
    const { ipAddress, ...refusal } = detail;
    await this.recordAdminEvent({
      realmId: master.id,
      ...actor,
      operationType: OperationType.UPDATE,
      resourceType: ResourceType.ADMIN_DELEGATION,
      resourcePath: 'admin-delegation',
      representation: { action: 'use-denied', ...refusal },
      ipAddress,
      always: true,
    });
  }

  async recordAdminEvent(params: RecordAdminEventParams): Promise<void> {
    const realm = await this.prisma.realm.findUnique({
      where: { id: params.realmId },
      select: { adminEventsEnabled: true },
    });
    if (!realm) return;
    if (!realm.adminEventsEnabled && !params.always) return;

    const actor = delegatedActor.getStore() ?? {
      adminUserId: params.adminUserId,
      ...(params.delegation && { delegation: params.delegation }),
    };

    // Every writer (the admin API interceptor, SCIM, auth flows,
    // impersonation) is redacted here, so none can record a secret, in the
    // database or in an audit stream.
    const representation =
      params.representation !== undefined
        ? (redactAdminRepresentation(
            params.representation,
          ) as Prisma.InputJsonValue)
        : undefined;

    // Appended to the realm's hash chain, in one transaction with its link.
    let recorded: AppendedEvent | null = null;
    try {
      recorded = await this.chain.append({
        realmId: params.realmId,
        ...actor,
        operationType: params.operationType,
        resourceType: params.resourceType,
        resourcePath: params.resourcePath,
        representation,
        ipAddress: params.ipAddress,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record admin event: ${(err as Error).message}`,
      );
    }

    // A user, role, group membership, client or realm settings change is
    // also a webhook event (non-blocking, best-effort). Like a login event,
    // it is sent only while the realm records these events.
    const webhookEvent = adminWebhookEvent(params);
    if (webhookEvent) {
      void this.webhooksService?.dispatchEvent({
        realmId: params.realmId,
        eventType: webhookEvent.eventType,
        payload: {
          ...webhookEvent.ids,
          ...actor,
          operationType: params.operationType,
          resourceType: params.resourceType,
          resourcePath: params.resourcePath,
          representation,
          ipAddress: params.ipAddress,
        },
      });
    }
    if (params.webhookEvents?.length) {
      void this.webhooksService?.dispatchEvents(
        params.realmId,
        params.webhookEvents.map((e) => ({
          eventType: e.eventType,
          payload: {
            ...e.ids,
            ...actor,
            resourceType: params.resourceType,
            resourcePath: params.resourcePath,
            ipAddress: params.ipAddress,
          },
        })),
      );
    }

    this.auditStreams?.dispatchToStreams(
      params.realmId,
      `admin.${params.operationType.toLowerCase()}`,
      {
        category: 'admin',
        ...actor,
        operationType: params.operationType,
        resourceType: params.resourceType,
        resourcePath: params.resourcePath,
        representation,
        ipAddress: params.ipAddress,
        // Its place in the realm's hash chain: a copy kept by the stream's
        // receiver is what shows a rewritten chain (admin-event-chain.ts).
        ...(recorded ? { seq: recorded.seq, hash: recorded.hash } : {}),
      },
    );
  }

  async queryLoginEvents(params: QueryEventsParams) {
    const where: Record<string, unknown> = { realmId: params.realmId };
    if (params.type) where['type'] = params.type;
    if (params.userId) where['userId'] = params.userId;
    if (params.clientId) where['clientId'] = params.clientId;
    if (params.dateFrom || params.dateTo) {
      const createdAt: Record<string, Date> = {};
      if (params.dateFrom) createdAt['gte'] = params.dateFrom;
      if (params.dateTo) createdAt['lte'] = params.dateTo;
      where['createdAt'] = createdAt;
    }

    return this.prisma.loginEvent.findMany({
      where: where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: params.first ?? 0,
      take: params.max ?? 100,
    });
  }

  async queryAdminEvents(params: QueryAdminEventsParams) {
    const where: Record<string, unknown> = { realmId: params.realmId };
    if (params.operationType) where['operationType'] = params.operationType;
    if (params.resourceType) where['resourceType'] = params.resourceType;
    if (params.dateFrom || params.dateTo) {
      const createdAt: Record<string, Date> = {};
      if (params.dateFrom) createdAt['gte'] = params.dateFrom;
      if (params.dateTo) createdAt['lte'] = params.dateTo;
      where['createdAt'] = createdAt;
    }

    const events = await this.prisma.adminEvent.findMany({
      where: where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: params.first ?? 0,
      take: params.max ?? 100,
    });
    const names = await resolveAdminActorNames(this.prisma, events);
    return events.map((event) => ({
      ...adminEventJson(event),
      actorName: names.get(event.adminUserId) ?? null,
    }));
  }

  async clearLoginEvents(realmId: string): Promise<void> {
    await this.prisma.loginEvent.deleteMany({ where: { realmId } });
  }

  /** Deletes the realm's admin events; their hash chain goes on from its head. */
  async clearAdminEvents(realmId: string): Promise<void> {
    await this.chain.clear(realmId);
  }

  /** Walks the realm's admin event hash chain and reports the first break. */
  async verifyAdminEvents(realmId: string): Promise<ChainVerification> {
    return this.chain.verify(realmId);
  }
}
