// Scheduled delivery goes through the SSRF-safe HTTP client, never raw fetch,
// so that is what these tests mock.
const mockSafePost = jest.fn();
jest.mock('../common/security/safe-http-client.js', () => ({
  ...jest.requireActual('../common/security/safe-http-client.js'),
  safePost: (...args: unknown[]) => mockSafePost(...args),
}));

// Any direct fetch() from the delivery path is a regression back to the
// unprotected client, so fail loudly rather than silently allowing it.
const mockFetch = jest.fn(() => {
  throw new Error('webhook delivery must not call fetch() directly');
});
global.fetch = mockFetch as any;

import { createHmac } from 'crypto';
import { WebhookSchedulerService } from './webhook-scheduler.service.js';
import { SsrfBlockedError } from '../common/security/safe-http-client.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('WebhookSchedulerService', () => {
  let service: WebhookSchedulerService;
  // Use `any` here because `webhookEvent` is not yet in the generated Prisma
  // client type — it will be after `prisma generate` runs following the
  // 20260324960000_add_webhook_event_queue migration.
  let prisma: MockPrismaService & { webhookEvent: Record<string, jest.Mock> };
  let crypto: CryptoService;

  const PLAINTEXT_SECRET = 'test-secret';

  const pendingEvent = {
    id: 'evt-1',
    realmId: 'realm-1',
    eventType: 'user.login',
    payload: {
      eventType: 'user.login',
      timestamp: '2026-03-24T00:00:00.000Z',
      realmId: 'realm-1',
      userId: 'user-1',
      clientId: 'my-app',
      details: { acr: 'urn:idenplane:acr:mfa', amr: ['pwd', 'otp'] },
    },
    status: 'PENDING',
    attempts: 0,
    maxAttempts: 4,
    nextRetryAt: new Date('2026-01-01'),
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  // Lazily constructed so that crypto is available first
  let mockWebhook: {
    id: string;
    realmId: string;
    url: string;
    secret: string;
    enabled: boolean;
    eventTypes: string[];
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    crypto = new CryptoService();
    service = new WebhookSchedulerService(prisma as any, crypto);
    // Build a webhook record whose secret is properly encrypted
    mockWebhook = {
      id: 'webhook-1',
      realmId: 'realm-1',
      url: 'https://example.com/hook',
      secret: crypto.encrypt(PLAINTEXT_SECRET),
      enabled: true,
      eventTypes: ['user.login'],
    };
    jest.clearAllMocks();
  });

  // ─── processQueue ─────────────────────────────────────────────────────────

  describe('shutdown', () => {
    it('waits for the tick in flight, then starts no new one', async () => {
      let release!: (rows: unknown[]) => void;
      prisma.webhookEvent.findMany.mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      // Two overlapping ticks, both still querying.
      void service.processQueue();
      void service.processQueue();

      let stopped = false;
      const stopping = service.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);

      release([]);
      await stopping;
      expect(stopped).toBe(true);

      prisma.webhookEvent.findMany.mockClear();
      await service.processQueue();
      expect(prisma.webhookEvent.findMany).not.toHaveBeenCalled();
    });
  });

  describe('processQueue', () => {
    it('retries the failed target after another target returned 2xx', async () => {
      const second = {
        ...mockWebhook,
        id: 'webhook-2',
        url: 'https://example.com/retry',
      };
      const deliveries = new Map<
        string,
        { webhookId: string; eventId: string; success?: boolean }
      >();
      prisma.webhook.findMany.mockImplementation(async ({ where }) =>
        [mockWebhook, second].filter(
          (hook) =>
            ![...deliveries.values()].some(
              (delivery) =>
                delivery.webhookId === hook.id &&
                delivery.eventId === where.deliveries?.none.eventId &&
                delivery.success,
            ),
        ),
      );
      prisma.webhookDelivery.create.mockImplementation(async ({ data }) => {
        const id = String(deliveries.size);
        deliveries.set(id, data);
        return { id };
      });
      prisma.webhookDelivery.update.mockImplementation(
        async ({ where, data }) =>
          Object.assign(deliveries.get(where.id)!, data),
      );
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhookEvent.findMany
        .mockResolvedValueOnce([pendingEvent])
        .mockResolvedValueOnce([
          { ...pendingEvent, status: 'FAILED', attempts: 1 },
        ]);
      mockSafePost
        .mockResolvedValueOnce({ statusCode: 204, body: '' })
        .mockResolvedValueOnce({ statusCode: 503, body: '' })
        .mockResolvedValueOnce({ statusCode: 204, body: '' });

      await service.processQueue();
      await service.processQueue();
      expect(mockSafePost.mock.calls.map(([url]) => url)).toEqual([
        mockWebhook.url,
        second.url,
        second.url,
      ]);
    });

    it('should do nothing when the queue is empty', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([]);

      await service.processQueue();

      expect(prisma.webhookEvent.updateMany).not.toHaveBeenCalled();
    });

    it('claims each event on the state it was read in before delivering it', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([]);
      prisma.webhookEvent.update.mockResolvedValue({});

      await service.processQueue();

      expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'evt-1',
          status: 'PENDING',
          updatedAt: (pendingEvent as { updatedAt?: Date }).updatedAt,
        },
        data: { status: 'PROCESSING' },
      });
      expect(prisma.webhook.findMany).toHaveBeenCalled();
    });

    it('does not deliver an event another process claimed first', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 0 });

      await service.processQueue();

      expect(prisma.webhook.findMany).not.toHaveBeenCalled();
      expect(prisma.webhookEvent.update).not.toHaveBeenCalled();
    });

    it('queries due PENDING and FAILED events, and PROCESSING ones whose lease ran out', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([]);
      const before = Date.now();

      await service.processQueue();

      const { where } = prisma.webhookEvent.findMany.mock.calls[0][0];
      expect(where.OR[0]).toEqual({
        status: { in: ['PENDING', 'FAILED'] },
        nextRetryAt: { lte: expect.any(Date) },
      });
      expect(where.OR[1].status).toBe('PROCESSING');
      const leaseCutoff = where.OR[1].updatedAt.lt.getTime();
      expect(before - leaseCutoff).toBeGreaterThanOrEqual(5 * 60_000 - 1000);
    });
  });

  // ─── processEvent ─────────────────────────────────────────────────────────

  describe('processEvent (via processQueue)', () => {
    it('should mark event DELIVERED when no subscribers exist', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      // No webhooks subscribed
      prisma.webhook.findMany.mockResolvedValue([]);
      prisma.webhookEvent.update.mockResolvedValue({});

      await service.processQueue();

      expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'evt-1' },
          data: expect.objectContaining({ status: 'DELIVERED' }),
        }),
      );
    });

    it('should mark event DELIVERED when HTTP delivery succeeds', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockResolvedValueOnce({ statusCode: 200, body: 'OK' });

      await service.processQueue();

      expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'evt-1' },
          data: expect.objectContaining({ status: 'DELIVERED' }),
        }),
      );
    });

    it('should schedule retry when HTTP delivery fails and attempts remain', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockRejectedValueOnce(new Error('Connection refused'));

      await service.processQueue();

      const updateCall = prisma.webhookEvent.update.mock.calls[0][0];
      expect(updateCall.data.status).toBe('FAILED');
      expect(updateCall.data.nextRetryAt).toBeInstanceOf(Date);
      expect(updateCall.data.nextRetryAt.getTime()).toBeGreaterThan(Date.now());
    });

    // Pins the documented 1s -> 10s -> 60s -> 10min backoff (issue #1332:
    // the scheduler previously indexed RETRY_DELAYS_MS by the new attempt
    // count instead of new attempt count - 1, so the 1s entry was never
    // reachable and the schedule was actually 10s -> 60s -> 600s over only
    // 4 total attempts instead of 5).
    it.each([
      [0, 1_000],
      [1, 10_000],
      [2, 60_000],
      [3, 600_000],
    ])(
      'schedules a retry with %d prior attempts and a %dms delay',
      async (attemptsBefore, expectedDelayMs) => {
        const event = {
          ...pendingEvent,
          attempts: attemptsBefore,
          maxAttempts: 5,
        };
        prisma.webhookEvent.findMany.mockResolvedValue([event]);
        prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
        prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
        prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
        prisma.webhookDelivery.update.mockResolvedValue({});
        prisma.webhookEvent.update.mockResolvedValue({});

        mockSafePost.mockRejectedValueOnce(new Error('Connection refused'));

        const now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
        try {
          await service.processQueue();
        } finally {
          clock.mockRestore();
        }

        const updateCall = prisma.webhookEvent.update.mock.calls[0][0];
        expect(updateCall.data.status).toBe('FAILED');
        expect(updateCall.data.nextRetryAt).toEqual(
          new Date(now + expectedDelayMs),
        );
      },
    );

    it('permanently fails after the 5th attempt, not the 4th', async () => {
      const event = { ...pendingEvent, attempts: 4, maxAttempts: 5 };
      prisma.webhookEvent.findMany.mockResolvedValue([event]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockRejectedValueOnce(new Error('Still down'));

      await service.processQueue();

      const updateCall = prisma.webhookEvent.update.mock.calls[0][0];
      expect(updateCall.data.status).toBe('FAILED');
      expect(updateCall.data.nextRetryAt).toBeUndefined();
    });

    it('should mark event terminally FAILED when all attempts are exhausted', async () => {
      const exhaustedEvent = {
        ...pendingEvent,
        status: 'FAILED',
        attempts: 4,
        maxAttempts: 4,
      };

      prisma.webhookEvent.findMany.mockResolvedValue([exhaustedEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockRejectedValueOnce(new Error('Still down'));

      await service.processQueue();

      const updateCall = prisma.webhookEvent.update.mock.calls[0][0];
      expect(updateCall.data.status).toBe('FAILED');
      // nextRetryAt should NOT be set for a terminal failure
      expect(updateCall.data.nextRetryAt).toBeUndefined();
    });

    it('should create a WebhookDelivery log record per subscriber', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockResolvedValueOnce({ statusCode: 200, body: 'OK' });

      await service.processQueue();

      expect(prisma.webhookDelivery.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            webhookId: 'webhook-1',
            eventType: 'user.login',
          }),
        }),
      );
    });

    it('should sign the payload with the decrypted secret', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockResolvedValueOnce({ statusCode: 200, body: 'OK' });

      await service.processQueue();

      const [, , sentHeaders] = mockSafePost.mock.calls[0] as [
        string,
        string,
        Record<string, string>,
      ];
      const sig = sentHeaders['X-Webhook-Signature'];
      expect(sig).toMatch(/^sha256=[a-f0-9]{64}$/);

      // The signature should differ from one computed with the ciphertext directly
      const wrongSig = service.signPayload(
        mockWebhook.secret,
        JSON.stringify(pendingEvent.payload),
      );
      expect(sig).not.toBe(wrongSig);
    });

    it('signs the time of sending with the body in X-Idenplane-Signature', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});
      mockSafePost.mockResolvedValueOnce({ statusCode: 200, body: 'OK' });

      const before = Math.floor(Date.now() / 1000);
      await service.processQueue();

      const [, sentBody, sentHeaders] = mockSafePost.mock.calls[0] as [
        string,
        string,
        Record<string, string>,
      ];
      expect(JSON.parse(sentBody)).toEqual(pendingEvent.payload);
      const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(
        sentHeaders['X-Idenplane-Signature'],
      );
      expect(match).not.toBeNull();
      const t = Number(match![1]);
      expect(t).toBeGreaterThanOrEqual(before);
      expect(match![2]).toBe(
        createHmac('sha256', PLAINTEXT_SECRET)
          .update(`${t}.${sentBody}`)
          .digest('hex'),
      );
    });

    it('sends the event id as X-Idenplane-Message-Id, the same on a retry', async () => {
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      prisma.webhookEvent.findMany.mockResolvedValueOnce([pendingEvent]);
      mockSafePost.mockRejectedValueOnce(new Error('Connection refused'));
      await service.processQueue();
      prisma.webhookEvent.findMany.mockResolvedValueOnce([
        { ...pendingEvent, status: 'FAILED', attempts: 1 },
      ]);
      mockSafePost.mockResolvedValueOnce({ statusCode: 200, body: 'OK' });
      await service.processQueue();

      const ids = mockSafePost.mock.calls.map(
        (c) => (c[2] as Record<string, string>)['X-Idenplane-Message-Id'],
      );
      expect(ids).toEqual(['evt-1', 'evt-1']);
    });

    it('finds subscribers by the event type and by the wildcards covering it', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([]);
      prisma.webhookEvent.update.mockResolvedValue({});

      await service.processQueue();

      const where = prisma.webhook.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ realmId: 'realm-1', enabled: true });
      expect([...where.eventTypes.hasSome].sort()).toEqual(
        ['*', 'user.*', 'user.login'].sort(),
      );
    });

    it('should fail the event without leaking the target when SSRF policy blocks delivery', async () => {
      prisma.webhookEvent.findMany.mockResolvedValue([pendingEvent]);
      prisma.webhookEvent.updateMany.mockResolvedValue({ count: 1 });
      prisma.webhook.findMany.mockResolvedValue([mockWebhook]);
      prisma.webhookDelivery.create.mockResolvedValue({ id: 'del-1' });
      prisma.webhookDelivery.update.mockResolvedValue({});
      prisma.webhookEvent.update.mockResolvedValue({});

      mockSafePost.mockRejectedValueOnce(new SsrfBlockedError());

      await service.processQueue();

      // The event is never marked DELIVERED for a blocked target...
      const eventUpdate = prisma.webhookEvent.update.mock.calls[0][0] as {
        data: { status: string; lastError?: string | null };
      };
      expect(eventUpdate.data.status).toBe('FAILED');

      // ...and neither the event nor the delivery row records anything about
      // the address that was rejected.
      expect(eventUpdate.data.lastError).toBe(
        'Delivery blocked: target address is not publicly routable',
      );
      const deliveryUpdate = prisma.webhookDelivery.update.mock.calls[0][0] as {
        data: { success: boolean; response?: string };
      };
      expect(deliveryUpdate.data.success).toBe(false);
      expect(deliveryUpdate.data.response).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    });
  });

  // ─── signPayload ──────────────────────────────────────────────────────────

  describe('signPayload', () => {
    it('should produce a sha256= prefixed HMAC signature', () => {
      const sig = service.signPayload(
        'my-secret',
        '{"eventType":"user.login"}',
      );
      expect(sig).toMatch(/^sha256=[a-f0-9]{64}$/);
    });

    it('should produce consistent signatures for the same inputs', () => {
      const sig1 = service.signPayload('s', 'body');
      const sig2 = service.signPayload('s', 'body');
      expect(sig1).toBe(sig2);
    });

    it('should produce different signatures for different secrets', () => {
      const sig1 = service.signPayload('secret-a', 'body');
      const sig2 = service.signPayload('secret-b', 'body');
      expect(sig1).not.toBe(sig2);
    });
  });
});
