import { createTestApp, type TestContext } from './setup';
import { WebhookSchedulerService } from '../src/webhooks/webhook-scheduler.service';
import { CryptoService } from '../src/crypto/crypto.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SchedulerRegistry } from '@nestjs/schedule';

/** How long a test waits for the queue to drain before it fails. */
const DRAIN_DEADLINE_MS = 60_000;

/** This suite's webhook: only deliveries to it are counted. */
const HOOK_URL = 'https://hooks.example.com/idenplane-outbox-e2e';

/**
 * The webhook outbox with more than one process draining it, as with
 * replicas or a rolling deploy. Each event must be delivered once, and an
 * event left PROCESSING by a process that died must be delivered later.
 * The HTTP call is replaced by a counter; everything else is real.
 *
 * Each test starts from an empty outbox for its realm and waits for the
 * queue to drain (by the database, not by a fixed time), so a slow runner
 * takes longer but never leaves events behind for the next test.
 */
describe('Webhook outbox with several processes (e2e)', () => {
  let ctx: TestContext;
  const REALM = 'e2e-webhook-outbox';
  let realmId: string;
  let webhookId: string;
  const sent: string[] = [];

  /** A scheduler as a separate process would have it, with its HTTP stubbed. */
  const scheduler = () => {
    const s = new WebhookSchedulerService(
      ctx.app.get(PrismaService),
      ctx.app.get(CryptoService),
    );
    jest
      .spyOn(
        s as unknown as { doHttpPost: () => Promise<unknown> },
        'doHttpPost',
      )
      .mockImplementation(async (...args: unknown[]) => {
        if (args[0] === HOOK_URL) {
          sent.push(JSON.parse(args[1] as string).id as string);
        }
        await new Promise((r) => setTimeout(r, 20));
        return { statusCode: 200, body: 'ok' };
      });
    return s;
  };

  // Due a second ago: the scheduler compares with its own clock, which may
  // trail the database's by a little.
  const enqueue = (n: number) =>
    Promise.all(
      Array.from({ length: n }, (_, i) =>
        ctx.prisma.$executeRawUnsafe(
          `INSERT INTO webhook_events (id, realm_id, event_type, payload, status, attempts, max_attempts, next_retry_at, created_at, updated_at)
           VALUES (gen_random_uuid(), '${realmId}', 'user.login', jsonb_build_object('id', 'evt-${n}-${i}'), 'PENDING', 0, 4, now() - interval '1 second', now(), now())`,
        ),
      ),
    );

  /** The realm's events by status. */
  const statuses = async (): Promise<Record<string, number>> => {
    const rows = await ctx.prisma.$queryRawUnsafe<
      Array<{ status: string; n: bigint }>
    >(
      `SELECT status, count(*) AS n FROM webhook_events WHERE realm_id = '${realmId}' GROUP BY status`,
    );
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  };

  /**
   * Delete the realm's events and deliveries, so each test starts empty, and
   * the events other suites left queued: the schedulers here drain every
   * realm, and those would take places in their batches.
   */
  const clearOutbox = async () => {
    await ctx.prisma.$executeRawUnsafe(
      `DELETE FROM webhook_events WHERE realm_id = '${realmId}' OR status <> 'DELIVERED'`,
    );
    await ctx.prisma.webhookDelivery.deleteMany({ where: { webhookId } });
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    // The app's own scheduler drains the outbox every 10 s too; stop it, so
    // the only processes draining it are the ones each test builds.
    const registry = ctx.app.get(SchedulerRegistry);
    for (const name of registry.getIntervals()) registry.deleteInterval(name);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.seedTestRealm(REALM);
    realmId = (
      await ctx.prisma.realm.findUniqueOrThrow({ where: { name: REALM } })
    ).id;
    webhookId = (
      await ctx.prisma.webhook.create({
        data: {
          realmId,
          url: HOOK_URL,
          secret: ctx.app.get(CryptoService).encrypt('whsec'),
          eventTypes: ['user.login'],
        },
      })
    ).id;
  }, 30_000);

  afterAll(async () => {
    await clearOutbox();
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  beforeEach(async () => {
    await clearOutbox();
    sent.length = 0;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('retries just the subscriber that failed', async () => {
    const flaky = await ctx.prisma.webhook.create({
      data: {
        realmId,
        url: 'https://hooks.example.com/flaky',
        secret: ctx.app.get(CryptoService).encrypt('whsec'),
        eventTypes: ['user.login'],
      },
    });
    const scheduler = new WebhookSchedulerService(
      ctx.app.get(PrismaService),
      ctx.app.get(CryptoService),
    );
    const post = jest.spyOn(
      scheduler as unknown as {
        doHttpPost: (
          url: string,
        ) => Promise<{ statusCode: number; body: string }>;
      },
      'doHttpPost',
    );
    let flakyAttempts = 0;
    post.mockImplementation(async (url) => ({
      statusCode: url === flaky.url && ++flakyAttempts === 1 ? 503 : 204,
      body: '',
    }));
    try {
      await enqueue(1);
      await scheduler.processQueue();
      expect(await statuses()).toEqual({ FAILED: 1 });
      await ctx.prisma.webhookEvent.updateMany({
        where: { realmId, status: 'FAILED' },
        data: { nextRetryAt: new Date(0) },
      });
      await scheduler.processQueue();
      expect(await statuses()).toEqual({ DELIVERED: 1 });
      expect(
        post.mock.calls.map(([url]) => url).filter((url) => url === HOOK_URL),
      ).toHaveLength(1);
      expect(flakyAttempts).toBe(2);
    } finally {
      await ctx.prisma.webhook.delete({ where: { id: flaky.id } });
    }
  });

  it(
    'delivers every event exactly once when three processes drain the queue at once',
    async () => {
      await enqueue(30);
      const processes = [scheduler(), scheduler(), scheduler()];

      // Each process keeps ticking, all three at once, until no event is
      // left to deliver. A slow runner needs more ticks, never fewer events.
      const deadline = Date.now() + DRAIN_DEADLINE_MS;
      let left: Record<string, number> = {};
      const drain = async (s: WebhookSchedulerService) => {
        for (;;) {
          await s.processQueue();
          left = await statuses();
          if ((left['DELIVERED'] ?? 0) === 30 || Date.now() > deadline) return;
          await new Promise((r) => setTimeout(r, 25));
        }
      };
      await Promise.all(processes.map(drain));

      expect(left).toEqual({ DELIVERED: 30 });
      expect(sent).toHaveLength(30);
      expect(new Set(sent).size).toBe(30);
      expect([...sent].sort()).toEqual(
        Array.from({ length: 30 }, (_, i) => `evt-30-${i}`).sort(),
      );
    },
    DRAIN_DEADLINE_MS + 30_000,
  );

  it('takes over an event left PROCESSING by a process that died, once its lease ran out', async () => {
    await ctx.prisma.$executeRawUnsafe(
      `INSERT INTO webhook_events (id, realm_id, event_type, payload, status, attempts, max_attempts, next_retry_at, created_at, updated_at)
       VALUES (gen_random_uuid(), '${realmId}', 'user.login', jsonb_build_object('id', 'stranded'), 'PROCESSING', 0, 4, now(), now(), now() - interval '6 minutes'),
              (gen_random_uuid(), '${realmId}', 'user.login', jsonb_build_object('id', 'in-flight'), 'PROCESSING', 0, 4, now(), now(), now())`,
    );

    await scheduler().processQueue();

    expect(sent).toEqual(['stranded']);
    // The one whose lease still runs is left to the process that holds it.
    expect(await statuses()).toEqual({ DELIVERED: 1, PROCESSING: 1 });
  });
});
