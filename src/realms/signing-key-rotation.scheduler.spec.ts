import { SigningKeyRotationScheduler } from './signing-key-rotation.scheduler.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';

const D = 86_400_000;
const T0 = Date.parse('2027-01-01T00:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms);

interface Row {
  id: string;
  realmId: string;
  kid: string;
  algorithm: string;
  publicKey: string;
  privateKey: string;
  active: boolean;
  createdAt: Date;
  activatesAt: Date | null;
}

const REALM = {
  id: 'r1',
  name: 'acme',
  signingKeyRotationDays: 90,
  signingKeyPrePublishHours: 24,
  signingKeyRetainDays: 0,
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  ssoSessionMaxLifespanRememberMe: 30 * 86_400,
  impersonationMaxDuration: 1800,
};

/** Prisma over an in-memory realm_signing_keys table, as the scheduler uses it. */
function fakePrisma(clock: { now: Date }) {
  const rows: Row[] = [];
  let ids = 0;
  const published = (r: Row) => r.active || r.activatesAt !== null;
  const realmSigningKey = {
    findMany: jest.fn(
      async ({ where }: { where: { realmId: string; algorithm?: string } }) =>
        rows.filter(
          (r) =>
            r.realmId === where.realmId &&
            published(r) &&
            (where.algorithm === undefined || r.algorithm === where.algorithm),
        ),
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; active: boolean };
        data: { active: boolean };
      }) => {
        const hit = rows.filter(
          (r) => r.id === where.id && r.active === where.active,
        );
        for (const r of hit) r.active = data.active;
        return { count: hit.length };
      },
    ),
    create: jest.fn(
      async ({ data }: { data: Omit<Row, 'id' | 'createdAt'> }) => {
        const row = { id: `k${++ids}`, createdAt: clock.now, ...data } as Row;
        rows.push(row);
        return row;
      },
    ),
    deleteMany: jest.fn(
      async ({ where }: { where: { id: { in: string[] } } }) => {
        const gone = rows.filter((r) => where.id.in.includes(r.id));
        for (const g of gone) rows.splice(rows.indexOf(g), 1);
        return { count: gone.length };
      },
    ),
  };
  const tx = { realmSigningKey, $executeRaw: jest.fn(async () => 0) };
  const prisma = {
    realm: { findMany: jest.fn(async () => [REALM]) },
    realmSigningKey,
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma, rows, tx };
}

describe('SigningKeyRotationScheduler', () => {
  const crypto = new CryptoService();
  const jwk = new JwkService();
  const clock = { now: at(0) };
  let db: ReturnType<typeof fakePrisma>;
  let events: { recordAdminEvent: jest.Mock };
  let leader: { isLeader: jest.Mock };
  let scheduler: SigningKeyRotationScheduler;

  beforeEach(async () => {
    clock.now = at(0);
    db = fakePrisma(clock);
    events = { recordAdminEvent: jest.fn(async () => undefined) };
    leader = { isLeader: jest.fn(() => true) };
    scheduler = new SigningKeyRotationScheduler(
      db.prisma as any,
      crypto,
      jwk,
      leader as any,
      events as any,
    );
    await db.prisma.realmSigningKey.create({
      data: {
        realmId: 'r1',
        ...signingKeySecrets.createData(crypto, await jwk.generateRsaKeyPair()),
        active: true,
        activatesAt: null,
      },
    });
  });

  const run = (ms: number) => {
    clock.now = at(ms);
    return scheduler.runRealm(REALM, at(ms));
  };

  it('publishes the next key ahead of time, not active, under a per-realm lock, and records it', async () => {
    const first = db.rows[0]!.kid;
    const out = await run(89 * D);
    expect(out.published).toEqual({
      kid: expect.any(String),
      activatesAt: at(90 * D),
    });
    expect(db.tx.$executeRaw).toHaveBeenCalled();
    const next = db.rows.find((r) => r.kid === out.published!.kid)!;
    expect(next).toMatchObject({ active: false, activatesAt: at(90 * D) });
    // Encrypted at rest like every signing key.
    expect(next.privateKey).not.toContain('PRIVATE KEY');
    expect(db.rows.find((r) => r.kid === first)!.active).toBe(true);
    expect(events.recordAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        realmId: 'r1',
        adminUserId: 'system',
        operationType: 'CREATE',
        resourcePath: `/admin/realms/acme/keys/${next.kid}`,
        representation: expect.objectContaining({
          action: 'published',
          scheduled: true,
        }),
        always: true,
      }),
    );
  });

  it('a second run at the same time does nothing (idempotent)', async () => {
    await run(89 * D);
    const again = await run(89 * D);
    expect(again).toEqual({ activated: null, published: null, retired: [] });
    expect(db.rows).toHaveLength(2);
    expect(events.recordAdminEvent).toHaveBeenCalledTimes(1);
  });

  it('activates the pending key at its time, then retires the old one after the retention', async () => {
    const first = db.rows[0]!.kid;
    const { published } = await run(89 * D);
    const act = await run(90 * D);
    expect(act.activated).toBe(published!.kid);
    expect(db.rows.every((r) => r.active)).toBe(true);
    expect(act.retired).toEqual([]);

    expect((await run(120 * D)).retired).toEqual([]);
    const ret = await run(121 * D);
    expect(ret.retired).toEqual([first]);
    expect(db.rows.map((r) => r.kid)).toEqual([published!.kid]);
    expect(events.recordAdminEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operationType: 'DELETE',
        representation: expect.objectContaining({
          action: 'retired',
          kid: first,
        }),
      }),
    );
  });

  it("runs each algorithm's keys as a schedule of their own", async () => {
    await db.prisma.realmSigningKey.create({
      data: {
        realmId: 'r1',
        ...signingKeySecrets.createData(
          crypto,
          await jwk.generateKeyPair('ES256'),
        ),
        active: true,
        activatesAt: null,
      },
    });
    clock.now = at(89 * D);
    await scheduler.runAll(at(89 * D));
    const pending = db.rows.filter((r) => !r.active);
    expect(pending.map((r) => r.algorithm).sort()).toEqual(['ES256', 'RS256']);
    expect(events.recordAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        representation: expect.objectContaining({
          action: 'published',
          algorithm: 'ES256',
        }),
      }),
    );
    // Each activates its own algorithm's next key.
    clock.now = at(90 * D);
    const es = await scheduler.runRealm(REALM, at(90 * D), 'ES256');
    expect(es.activated).toBe(
      pending.find((r) => r.algorithm === 'ES256')!.kid,
    );
    expect(
      db.rows.find((r) => r.algorithm === 'RS256' && !r.active),
    ).toBeTruthy();
  });

  it('runs on the leader only', async () => {
    leader.isLeader.mockReturnValue(false);
    await scheduler.tick();
    expect(db.prisma.realm.findMany).not.toHaveBeenCalled();
    leader.isLeader.mockReturnValue(true);
    await scheduler.tick();
    expect(db.prisma.realm.findMany).toHaveBeenCalled();
  });

  it('keeps going when one realm fails', async () => {
    db.prisma.realm.findMany.mockResolvedValueOnce([
      { ...REALM, id: 'broken', name: 'broken' },
      REALM,
    ] as never);
    const findMany = db.prisma.realmSigningKey.findMany;
    findMany.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    await scheduler.runAll(at(89 * D));
    expect(db.rows).toHaveLength(2);
  });
});
