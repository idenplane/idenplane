// Mock JwkService module to avoid importing jose (ESM-only)
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { defer, lastValueFrom } from 'rxjs';
import { AdminEventInterceptor } from './admin-event.interceptor.js';
import { EventsService } from './events.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import { LoginEventType, OperationType, ResourceType } from './event-types.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { PluginManagerService } from '../plugins/plugin-manager.service.js';
import { AuditStreamsService } from './audit-streams.service.js';

describe('EventsService', () => {
  let service: EventsService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    prisma = createMockPrismaService();
    // Admin events are appended in a transaction (the hash chain).
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );
    service = new EventsService(prisma as any);
  });

  // ─── where events go besides the database ──────────────────

  describe('fan-out to webhooks, plugins and audit streams', () => {
    let webhooks: { dispatchEvent: jest.Mock; dispatchEvents: jest.Mock };
    let plugins: { dispatchEvent: jest.Mock };
    let streams: { dispatchToStreams: jest.Mock };

    beforeEach(() => {
      webhooks = {
        dispatchEvent: jest.fn().mockResolvedValue(undefined),
        dispatchEvents: jest.fn().mockResolvedValue(undefined),
      };
      plugins = { dispatchEvent: jest.fn().mockResolvedValue(undefined) };
      streams = { dispatchToStreams: jest.fn() };
      const byType = new Map<unknown, unknown>([
        [WebhooksService, webhooks],
        [PluginManagerService, plugins],
        [AuditStreamsService, streams],
      ]);
      const moduleRef = { get: jest.fn((type: unknown) => byType.get(type)) };
      service = new EventsService(prisma as any, moduleRef as any);
      service.onApplicationBootstrap();
    });

    describe('dispatchAdminWebhookEvents', () => {
      const source = {
        adminUserId: 'system:ldap-sync',
        resourceType: 'USER_FEDERATION' as const,
        resourcePath: '/admin/realms/acme/user-federation/fed-1/sync',
      };
      type Batch = Parameters<EventsService['dispatchAdminWebhookEvents']>[1];
      const events: Batch = [
        {
          eventType: 'user.created',
          ids: { userId: 'user-1' },
          operationType: 'CREATE' as const,
          representation: { username: 'alice' },
        },
        {
          eventType: 'group.member_added',
          ids: { userId: 'user-1', groupId: 'group-1' },
          operationType: 'CREATE' as const,
        },
      ];

      it('queues the events, in one batch, as the admin API sends them', async () => {
        prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
        await service.dispatchAdminWebhookEvents('realm-1', events, source);
        expect(webhooks.dispatchEvents).toHaveBeenCalledTimes(1);
        expect(webhooks.dispatchEvents).toHaveBeenCalledWith('realm-1', [
          {
            eventType: 'user.created',
            payload: {
              userId: 'user-1',
              ...source,
              operationType: 'CREATE',
              representation: { username: 'alice' },
            },
          },
          {
            eventType: 'group.member_added',
            payload: {
              userId: 'user-1',
              groupId: 'group-1',
              ...source,
              operationType: 'CREATE',
            },
          },
        ]);
        expect(prisma.adminEvent.create).not.toHaveBeenCalled();
      });

      it('sends nothing while the realm records no admin events, or for no events', async () => {
        prisma.realm.findUnique.mockResolvedValue({
          adminEventsEnabled: false,
        });
        await service.dispatchAdminWebhookEvents('realm-1', events, source);
        await service.dispatchAdminWebhookEvents('realm-1', [], source);
        expect(webhooks.dispatchEvents).not.toHaveBeenCalled();
        expect(prisma.realm.findUnique).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      {
        type: LoginEventType.LOGIN,
        eventType: 'user.login',
        details: { acr: 'urn:idenplane:acr:mfa', amr: ['pwd', 'otp'] },
      },
      {
        type: LoginEventType.MFA_VERIFY,
        eventType: 'user.mfa_verify',
        details: { method: 'recovery_code' },
      },
      {
        type: LoginEventType.MFA_VERIFY_ERROR,
        eventType: 'user.mfa_verify_error',
        details: { method: 'webauthn' },
      },
    ])(
      'keeps $type details in storage, webhooks, plugins and audit streams',
      async ({ type, eventType, details }) => {
        prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: true });
        prisma.loginEvent.create.mockResolvedValue({});

        const fields = { userId: 'user-1', clientId: 'my-app', details };
        await service.recordLoginEvent({
          realmId: 'realm-1',
          type,
          ...fields,
        });

        expect(prisma.loginEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ type, ...fields }),
        });
        expect(webhooks.dispatchEvent).toHaveBeenCalledWith({
          realmId: 'realm-1',
          eventType,
          payload: expect.objectContaining(fields),
        });
        expect(plugins.dispatchEvent).toHaveBeenCalledWith(
          expect.objectContaining({ type: eventType, ...fields }),
        );
        expect(streams.dispatchToStreams).toHaveBeenCalledWith(
          'realm-1',
          eventType,
          expect.objectContaining({ category: 'login', type, ...fields }),
        );
      },
    );

    it('sends nothing for a realm with events off', async () => {
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: false });
      await service.recordLoginEvent({
        realmId: 'realm-1',
        type: LoginEventType.LOGIN,
      });
      expect(webhooks.dispatchEvent).not.toHaveBeenCalled();
      expect(streams.dispatchToStreams).not.toHaveBeenCalled();
    });

    it('sends an admin event to the audit streams, redacted', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.adminEvent.create.mockResolvedValue({});

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'admin-1',
        operationType: OperationType.CREATE,
        resourceType: ResourceType.CLIENT,
        resourcePath: 'clients/c-1',
        representation: { clientId: 'c-1', secret: 's3cret' },
      });

      expect(streams.dispatchToStreams).toHaveBeenCalledWith(
        'realm-1',
        'admin.create',
        expect.objectContaining({
          category: 'admin',
          resourcePath: 'clients/c-1',
        }),
      );
      const sent = JSON.stringify(streams.dispatchToStreams.mock.calls[0][2]);
      expect(sent).not.toContain('s3cret');
    });

    it('keeps the delegated actor on service and interceptor events', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      const actor = {
        adminUserId: 'admin-1',
        delegation: { via: 'mcp', clientId: 'connector' },
      };
      const request = {
        method: 'DELETE',
        path: '/admin/realms/acme/clients/target',
        realm: { id: 'realm-1' },
        adminUser: {
          userId: actor.adminUserId,
          delegated: { scope: 'write', clientId: 'connector' },
        },
      };
      const context = { switchToHttp: () => ({ getRequest: () => request }) };
      const interceptor = new AdminEventInterceptor(service);
      const record = jest.spyOn(service, 'recordAdminEvent');
      const inner = {
        realmId: 'realm-1',
        adminUserId: 'system',
        operationType: OperationType.UPDATE,
        resourceType: ResourceType.SCIM_TOKEN,
        resourcePath: 'scim-tokens/example',
        representation: { delegation: { clientId: 'untrusted' } },
      };
      await lastValueFrom(
        interceptor.intercept(context as never, {
          handle: () => defer(() => service.recordAdminEvent(inner)),
        }),
      );
      // The interceptor records its event without holding up the response.
      await Promise.all(record.mock.results.map((r) => r.value));
      expect(prisma.adminEvent.create).toHaveBeenCalledTimes(2);
      for (const [args] of prisma.adminEvent.create.mock.calls) {
        expect(args.data).toMatchObject(actor);
      }
      expect(webhooks.dispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ ...actor, clientId: 'target' }),
        }),
      );
      expect(streams.dispatchToStreams).toHaveBeenCalledWith(
        'realm-1',
        'admin.delete',
        expect.objectContaining(actor),
      );
      await service.recordAdminEvent(inner);
      expect(
        prisma.adminEvent.create.mock.calls[2][0].data.delegation,
      ).toBeUndefined();
      expect(prisma.adminEvent.create.mock.calls[2][0].data.adminUserId).toBe(
        'system',
      );
    });

    it('sends an admin change to webhooks as its event type, redacted', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.adminEvent.create.mockResolvedValue({});

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'admin-1',
        operationType: OperationType.CREATE,
        resourceType: ResourceType.USER,
        resourcePath: '/admin/realms/acme/users',
        representation: { username: 'jo', password: 'hunter2-long' },
        ipAddress: '203.0.113.7',
        createdId: 'user-9',
      });

      expect(webhooks.dispatchEvent).toHaveBeenCalledWith({
        realmId: 'realm-1',
        eventType: 'user.created',
        payload: expect.objectContaining({
          userId: 'user-9',
          adminUserId: 'admin-1',
          operationType: 'CREATE',
          resourceType: 'USER',
          resourcePath: '/admin/realms/acme/users',
          ipAddress: '203.0.113.7',
          representation: expect.objectContaining({ username: 'jo' }),
        }),
      });
      const sent = JSON.stringify(webhooks.dispatchEvent.mock.calls[0][0]);
      expect(sent).not.toContain('hunter2-long');
    });

    it('sends a role grant and a group membership change to webhooks', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.adminEvent.create.mockResolvedValue({});

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'admin-1',
        operationType: OperationType.CREATE,
        resourceType: ResourceType.USER,
        resourcePath: '/admin/realms/acme/users/u1/role-mappings/realm',
        representation: { roles: ['admin'] },
      });
      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'admin-1',
        operationType: OperationType.DELETE,
        resourceType: ResourceType.USER,
        resourcePath: '/admin/realms/acme/users/u1/groups/g1',
      });

      expect(webhooks.dispatchEvent.mock.calls.map((c) => c[0])).toEqual([
        expect.objectContaining({
          eventType: 'role.assigned',
          payload: expect.objectContaining({ userId: 'u1' }),
        }),
        expect.objectContaining({
          eventType: 'group.member_removed',
          payload: expect.objectContaining({ userId: 'u1', groupId: 'g1' }),
        }),
      ]);
    });

    it('sends a SCIM group change and the members it added or removed', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.adminEvent.create.mockResolvedValue({});

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'scim',
        operationType: OperationType.PATCH,
        resourceType: ResourceType.GROUP,
        resourcePath: '/scim/v2/Groups/g1',
        webhookEvents: [
          {
            eventType: 'group.member_added',
            ids: { userId: 'u1', groupId: 'g1' },
          },
          {
            eventType: 'group.member_removed',
            ids: { userId: 'u2', groupId: 'g1' },
          },
        ],
      });

      expect(webhooks.dispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'group.updated',
          payload: expect.objectContaining({ groupId: 'g1' }),
        }),
      );
      expect(webhooks.dispatchEvents).toHaveBeenCalledWith('realm-1', [
        {
          eventType: 'group.member_added',
          payload: expect.objectContaining({
            userId: 'u1',
            groupId: 'g1',
            adminUserId: 'scim',
          }),
        },
        {
          eventType: 'group.member_removed',
          payload: expect.objectContaining({ userId: 'u2', groupId: 'g1' }),
        },
      ]);
    });

    it('sends no SCIM membership events while the realm records no admin events', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: false });

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'scim',
        operationType: OperationType.PATCH,
        resourceType: ResourceType.GROUP,
        resourcePath: '/scim/v2/Groups/g1',
        webhookEvents: [
          {
            eventType: 'group.member_added',
            ids: { userId: 'u1', groupId: 'g1' },
          },
        ],
      });

      expect(webhooks.dispatchEvents).not.toHaveBeenCalled();
    });

    it('sends no webhook for an admin change that has no event type', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.adminEvent.create.mockResolvedValue({});

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'admin-1',
        operationType: OperationType.UPDATE,
        resourceType: ResourceType.THEME,
        resourcePath: '/admin/realms/acme/themes/t1',
      });

      expect(webhooks.dispatchEvent).not.toHaveBeenCalled();
      expect(streams.dispatchToStreams).toHaveBeenCalled();
    });

    it('sends no admin webhook for a realm with admin events off', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: false });

      await service.recordAdminEvent({
        realmId: 'realm-1',
        adminUserId: 'admin-1',
        operationType: OperationType.UPDATE,
        resourceType: ResourceType.REALM,
        resourcePath: '/admin/realms/acme',
      });

      expect(webhooks.dispatchEvent).not.toHaveBeenCalled();
    });

    it('still records events when a listener is not available', async () => {
      const moduleRef = {
        get: jest.fn(() => {
          throw new Error('not found');
        }),
      };
      service = new EventsService(prisma as any, moduleRef as any);
      service.onApplicationBootstrap();
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: true });
      prisma.loginEvent.create.mockResolvedValue({});

      await service.recordLoginEvent({
        realmId: 'realm-1',
        type: LoginEventType.LOGIN,
      });

      expect(prisma.loginEvent.create).toHaveBeenCalled();
    });
  });

  // ─── recordLoginEvent ─────────────────────────────────────

  describe('recordLoginEvent', () => {
    const loginParams = {
      realmId: 'realm-1',
      userId: 'user-1',
      sessionId: 'session-1',
      type: LoginEventType.LOGIN,
      clientId: 'my-app',
      ipAddress: '127.0.0.1',
    };

    it('should create event when realm.eventsEnabled is true', async () => {
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: true });
      prisma.loginEvent.create.mockResolvedValue({});

      await service.recordLoginEvent(loginParams);

      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { id: 'realm-1' },
        select: { eventsEnabled: true },
      });
      expect(prisma.loginEvent.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          userId: 'user-1',
          sessionId: 'session-1',
          type: 'LOGIN',
          clientId: 'my-app',
          ipAddress: '127.0.0.1',
          error: undefined,
          details: undefined,
        },
      });
    });

    it('should NOT create event when realm.eventsEnabled is false', async () => {
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: false });

      await service.recordLoginEvent(loginParams);

      expect(prisma.loginEvent.create).not.toHaveBeenCalled();
    });

    it('should not throw when prisma.create fails (fire-and-forget)', async () => {
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: true });
      prisma.loginEvent.create.mockRejectedValue(new Error('DB write failed'));

      await expect(
        service.recordLoginEvent(loginParams),
      ).resolves.toBeUndefined();
    });
  });

  // ─── recordAdminEvent ─────────────────────────────────────

  describe('recordAdminEvent', () => {
    const adminParams = {
      realmId: 'realm-1',
      adminUserId: 'admin-1',
      operationType: OperationType.CREATE,
      resourceType: ResourceType.USER,
      resourcePath: '/users/user-1',
      ipAddress: '10.0.0.1',
    };

    it('should create event when realm.adminEventsEnabled is true', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.adminEvent.create.mockResolvedValue({});

      await service.recordAdminEvent(adminParams);

      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { id: 'realm-1' },
        select: { adminEventsEnabled: true },
      });
      expect(prisma.adminEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          adminUserId: 'admin-1',
          operationType: 'CREATE',
          resourceType: 'USER',
          resourcePath: '/users/user-1',
          ipAddress: '10.0.0.1',
          // The first event of the realm's hash chain.
          seq: 1n,
          prevHash: '0'.repeat(64),
          hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
      });
      // The chain head moves with it, in the same transaction.
      expect(prisma.adminEventChain.update).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        data: {
          lastSeq: 1n,
          sealedSeq: 1n,
          headHash: prisma.adminEvent.create.mock.calls[0][0].data.hash,
        },
      });
    });

    it('sends the chain position and hash to the audit streams', async () => {
      const streams = { dispatchToStreams: jest.fn() };
      service = new EventsService(
        prisma as any,
        {
          get: (t: unknown) => (t === AuditStreamsService ? streams : {}),
        } as any,
      );
      service.onApplicationBootstrap();
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      await service.recordAdminEvent(adminParams);
      expect(streams.dispatchToStreams).toHaveBeenCalledWith(
        'realm-1',
        'admin.create',
        expect.objectContaining({
          seq: 1,
          hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
      );
    });

    it('does not throw when the write fails (the event is lost, the request is not)', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: true });
      prisma.$transaction.mockRejectedValueOnce(new Error('DB down'));
      await expect(
        service.recordAdminEvent(adminParams),
      ).resolves.toBeUndefined();
    });

    it('should NOT create event when realm.adminEventsEnabled is false', async () => {
      prisma.realm.findUnique.mockResolvedValue({ adminEventsEnabled: false });

      await service.recordAdminEvent(adminParams);

      expect(prisma.adminEvent.create).not.toHaveBeenCalled();
    });
  });

  // ─── queryLoginEvents ─────────────────────────────────────

  describe('queryLoginEvents', () => {
    it('should query with correct filters', async () => {
      const dateFrom = new Date('2025-01-01');
      const dateTo = new Date('2025-12-31');
      const mockEvents = [{ id: 'evt-1', type: 'LOGIN' }];
      prisma.loginEvent.findMany.mockResolvedValue(mockEvents);

      const result = await service.queryLoginEvents({
        realmId: 'realm-1',
        type: 'LOGIN',
        userId: 'user-1',
        clientId: 'my-app',
        dateFrom,
        dateTo,
        first: 10,
        max: 50,
      });

      expect(result).toEqual(mockEvents);
      expect(prisma.loginEvent.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          type: 'LOGIN',
          userId: 'user-1',
          clientId: 'my-app',
          createdAt: {
            gte: dateFrom,
            lte: dateTo,
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 10,
        take: 50,
      });
    });
  });

  describe('failed sign-in attribution', () => {
    it('resolves an email in the event realm and records the submitted identifier', async () => {
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: true });
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.findMany.mockResolvedValue([{ id: 'user-1' }]);

      await service.recordLoginEvent({
        realmId: 'realm-1',
        type: LoginEventType.LOGIN_ERROR,
        username: ' Alice@example.test ',
      });

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: {
          realmId_username: {
            realmId: 'realm-1',
            username: ' Alice@example.test ',
          },
        },
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          email: { equals: 'Alice@example.test', mode: 'insensitive' },
        },
        take: 2,
      });
      expect(prisma.loginEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-1',
          details: { username: 'Alice@example.test' },
        }),
      });
    });

    it('records an unknown username with no user ID and limits its length', async () => {
      prisma.realm.findUnique.mockResolvedValue({ eventsEnabled: true });
      prisma.user.findUnique.mockResolvedValue(null);
      await service.recordLoginEvent({
        realmId: 'realm-1',
        type: LoginEventType.LOGIN_ERROR,
        username: `  ${'a'.repeat(300)}  `,
      });

      expect(prisma.loginEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: null,
          details: { username: 'a'.repeat(255) },
        }),
      });
    });
  });

  // ─── clearLoginEvents ─────────────────────────────────────

  describe('clearLoginEvents', () => {
    it('should delete events for the given realm', async () => {
      prisma.loginEvent.deleteMany.mockResolvedValue({ count: 5 });

      await service.clearLoginEvents('realm-1');

      expect(prisma.loginEvent.deleteMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
      });
    });
  });

  // ─── queryAdminEvents ─────────────────────────────────────

  describe('queryAdminEvents', () => {
    it('looks up actor names in one query for the page and preserves the recorded IDs', async () => {
      const ids = [
        'api-key:admin',
        'api-key:key-1',
        'u1',
        'api-key:deleted',
        'deleted',
        'u1',
      ];
      prisma.adminEvent.findMany.mockResolvedValue(
        ids.map((adminUserId) => ({ adminUserId })),
      );
      prisma.$queryRaw.mockResolvedValue([
        { actorId: 'api-key:key-1', name: 'Operations' },
        { actorId: 'u1', name: 'alice' },
      ]);

      await expect(
        service.queryAdminEvents({ realmId: 'realm-1' }),
      ).resolves.toEqual(
        ids.map((adminUserId, i) => ({
          adminUserId,
          actorName: [
            'ADMIN_API_KEY',
            'Operations',
            'alice',
            null,
            null,
            'alice',
          ][i],
        })),
      );
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalledWith(
        expect.objectContaining({
          values: ['u1', 'deleted', 'api-key:', 'key-1', 'deleted'],
        }),
      );
    });

    it('should query with correct filters', async () => {
      const dateFrom = new Date('2025-01-01');
      const dateTo = new Date('2025-12-31');
      const mockEvents = [
        { id: 'aevt-1', operationType: 'CREATE', adminUserId: 'api-key:admin' },
      ];
      prisma.adminEvent.findMany.mockResolvedValue(mockEvents);

      const result = await service.queryAdminEvents({
        realmId: 'realm-1',
        operationType: 'CREATE',
        resourceType: 'USER',
        dateFrom,
        dateTo,
        first: 0,
        max: 25,
      });

      expect(result).toEqual([
        { ...mockEvents[0], actorName: 'ADMIN_API_KEY' },
      ]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.adminEvent.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          operationType: 'CREATE',
          resourceType: 'USER',
          createdAt: {
            gte: dateFrom,
            lte: dateTo,
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 25,
      });
    });
  });
});
