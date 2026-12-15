import { createHash } from 'crypto';
import {
  AdminEventChainStore,
  GENESIS_HASH,
  adminEventJson,
  canonicalJson,
  canonicalRow,
  chainHash,
  type ChainedRow,
} from './admin-event-chain.js';

interface Row extends Omit<ChainedRow, 'seq'> {
  seq: bigint | null;
  prevHash: string | null;
  hash: string | null;
}

interface Chain {
  realmId: string;
  lastSeq: bigint;
  sealedSeq: bigint;
  headHash: string | null;
  anchorSeq: bigint;
  anchorHash: string | null;
  legacyNext: bigint;
  legacyEnd: bigint;
}

/** Prisma over in-memory admin_events and admin_event_chains, as append and verify use them. */
function fakePrisma() {
  const rows: Row[] = [];
  const chains = new Map<string, Chain>();
  const chainOf = (realmId: string): Chain => {
    let c = chains.get(realmId);
    if (!c) {
      c = {
        realmId,
        lastSeq: 0n,
        sealedSeq: 0n,
        headHash: null,
        anchorSeq: 0n,
        anchorHash: null,
        legacyNext: 1n,
        legacyEnd: 0n,
      };
      chains.set(realmId, c);
    }
    return c;
  };
  const inRange = (r: Row, w: { gt?: bigint; lte?: bigint }) =>
    r.seq !== null &&
    (w.gt === undefined || r.seq > w.gt) &&
    (w.lte === undefined || r.seq <= w.lte);
  const tx = {
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () => []),
    adminEventChain: {
      findUniqueOrThrow: jest.fn(
        async ({ where }: { where: { realmId: string } }) => ({
          ...chainOf(where.realmId),
        }),
      ),
      findUnique: jest.fn(async ({ where }: { where: { realmId: string } }) =>
        chains.has(where.realmId) ? { ...chains.get(where.realmId)! } : null,
      ),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { realmId: string };
          data: Partial<Chain>;
        }) => Object.assign(chainOf(where.realmId), data),
      ),
    },
    adminEvent: {
      create: jest.fn(async ({ data }: { data: Row }) => {
        const row = {
          ...data,
          // What a JSON column gives back.
          representation:
            typeof data.representation === 'object' &&
            data.representation !== null
              ? JSON.parse(JSON.stringify(data.representation))
              : null,
        };
        rows.push(row);
        return row;
      }),
      count: jest.fn(
        async ({
          where,
        }: {
          where: { realmId: string; OR: [unknown, { seq: { gt: bigint } }] };
        }) =>
          rows.filter(
            (r) =>
              r.realmId === where.realmId &&
              (r.seq === null || r.seq > where.OR[1].seq.gt),
          ).length,
      ),
      findMany: jest.fn(
        async ({
          where,
          take,
        }: {
          where: { realmId: string; seq: { gt: bigint; lte: bigint } };
          take: number;
        }) =>
          rows
            .filter((r) => r.realmId === where.realmId && inRange(r, where.seq))
            .sort((a, b) => Number(a.seq! - b.seq!))
            .slice(0, take),
      ),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma, rows, chains, chainOf };
}

const event = (n: number) => ({
  realmId: 'r1',
  adminUserId: 'admin-1',
  operationType: 'UPDATE',
  resourceType: 'USER',
  resourcePath: `/admin/realms/acme/users/u${n}`,
  representation: {
    b: n,
    a: { z: [1, { y: true, x: null }], when: new Date(0) },
  },
  ipAddress: '203.0.113.7',
});

describe('admin event hash chain', () => {
  describe('canonical form', () => {
    it('sorts keys at every level and has no whitespace', () => {
      expect(
        canonicalJson({ b: 1, a: { d: [3, { f: 1, e: 2 }], c: 'x' } }),
      ).toBe('{"a":{"c":"x","d":[3,{"e":2,"f":1}]},"b":1}');
    });

    it('treats integer-like keys as strings, not in JavaScript object order', () => {
      // A plain object would list "10" before "9"; a string sort puts "10" first too,
      // but "a" after both: the order does not depend on how the object was built.
      expect(canonicalJson({ a: 1, 9: 2, 10: 3 })).toBe('{"10":3,"9":2,"a":1}');
    });

    it('drops undefined members and makes undefined array items null, as JSON does', () => {
      expect(canonicalJson({ a: undefined, b: [undefined, 1] })).toBe(
        '{"b":[null,1]}',
      );
      expect(canonicalJson(undefined)).toBe('null');
    });

    it('gives the same text whatever the key order of the stored JSON', () => {
      const row: ChainedRow = {
        seq: 1n,
        id: 'e1',
        realmId: 'r1',
        adminUserId: 'a',
        operationType: 'CREATE',
        resourceType: 'USER',
        resourcePath: '/x',
        representation: { b: 1, a: 2 },
        ipAddress: null,
        createdAt: new Date(0),
      };
      expect(canonicalRow(row)).toBe(
        canonicalRow({ ...row, representation: { a: 2, b: 1 } }),
      );
      expect(canonicalRow(row)).toContain(
        '"idenplane.admin-event.v1","1","e1","r1"',
      );
    });

    it('hashes the previous hash and the canonical row with SHA-256', () => {
      const row: ChainedRow = {
        seq: 7n,
        id: 'e7',
        realmId: 'r1',
        adminUserId: 'a',
        operationType: 'DELETE',
        resourceType: 'CLIENT',
        resourcePath: '/c',
        representation: null,
        ipAddress: '198.51.100.1',
        createdAt: new Date('2027-01-01T00:00:00.000Z'),
      };
      const expected = createHash('sha256')
        .update(`${GENESIS_HASH}\n${canonicalRow(row)}`)
        .digest('hex');
      expect(chainHash(GENESIS_HASH, row)).toBe(expected);
      // The nullable column must not change a pre-migration hash.
      expect(chainHash(GENESIS_HASH, { ...row, delegation: null })).toBe(
        expected,
      );
      // Every field counts.
      expect(chainHash(GENESIS_HASH, { ...row, resourcePath: '/d' })).not.toBe(
        expected,
      );
      expect(chainHash(GENESIS_HASH, { ...row, seq: 8n })).not.toBe(expected);
      expect(chainHash('1'.repeat(64), row)).not.toBe(expected);
    });

    it('turns the BIGINT position into a number for JSON', () => {
      expect(adminEventJson({ id: 'x', seq: 12n })).toEqual({
        id: 'x',
        seq: 12,
      });
      expect(adminEventJson({ id: 'x', seq: null })).toEqual({
        id: 'x',
        seq: null,
      });
    });
  });

  describe('append and verify', () => {
    let db: ReturnType<typeof fakePrisma>;
    let store: AdminEventChainStore;

    beforeEach(async () => {
      db = fakePrisma();
      store = new AdminEventChainStore(db.prisma as any);
      for (let i = 1; i <= 5; i++) await store.append(event(i));
    });

    it('chains each event to the one before it, in one transaction with the chain head', async () => {
      expect(db.rows.map((r) => r.seq)).toEqual([1n, 2n, 3n, 4n, 5n]);
      expect(db.rows[0]!.prevHash).toBe(GENESIS_HASH);
      for (let i = 1; i < 5; i++) {
        expect(db.rows[i]!.prevHash).toBe(db.rows[i - 1]!.hash);
      }
      const chain = db.chains.get('r1')!;
      expect(chain).toMatchObject({
        lastSeq: 5n,
        sealedSeq: 5n,
        headHash: db.rows[4]!.hash,
      });
      expect(db.prisma.$transaction).toHaveBeenCalledTimes(5);
      // The chain row is locked before it is read.
      expect(db.prisma.$queryRaw).toHaveBeenCalledTimes(5);
    });

    it('an intact chain verifies', async () => {
      const v = await store.verify('r1');
      expect(v).toMatchObject({
        ok: true,
        checked: 5,
        pending: 0,
        anchor: { seq: 0, hash: GENESIS_HASH },
        head: { seq: 5, hash: db.rows[4]!.hash },
        firstBreak: null,
      });
    });

    it('detects a removed delegation in a chain with ordinary events', async () => {
      const delegation = { via: 'mcp', clientId: 'connector' } as const;
      await store.append({ ...event(6), delegation });
      expect(db.rows[5].delegation).toEqual(delegation);
      expect((await store.verify('r1')).ok).toBe(true);
      db.rows[5].delegation = null;
      expect((await store.verify('r1')).firstBreak).toMatchObject({
        seq: 6,
        reason: 'modified',
      });
    });

    it('a changed row is reported as modified, at that row', async () => {
      db.rows[2]!.resourcePath = '/admin/realms/acme/users/someone-else';
      const v = await store.verify('r1');
      expect(v.ok).toBe(false);
      expect(v.checked).toBe(2);
      expect(v.firstBreak).toMatchObject({
        seq: 3,
        id: db.rows[2]!.id,
        reason: 'modified',
      });
    });

    it('a changed representation is caught too', async () => {
      (db.rows[1]!.representation as Record<string, unknown>)['b'] = 99;
      expect((await store.verify('r1')).firstBreak).toMatchObject({
        seq: 2,
        reason: 'modified',
      });
    });

    it('a row rewritten with a recomputed hash breaks the link of the next one', async () => {
      const r = db.rows[1]!;
      r.adminUserId = 'someone-else';
      r.hash = chainHash(r.prevHash!, { ...r, seq: r.seq! });
      expect((await store.verify('r1')).firstBreak).toMatchObject({
        seq: 3,
        reason: 'linkage',
      });
    });

    it('a deleted row is reported at the row after it', async () => {
      db.rows.splice(1, 1);
      expect((await store.verify('r1')).firstBreak).toMatchObject({
        seq: 3,
        reason: 'linkage',
      });
    });

    it('rows deleted at the end are reported as truncated', async () => {
      db.rows.splice(3, 2);
      const v = await store.verify('r1');
      expect(v.checked).toBe(3);
      expect(v.firstBreak).toMatchObject({ seq: null, reason: 'truncated' });
    });

    it('a row without its hash in the hashed range is reported', async () => {
      db.rows[0]!.hash = null;
      expect((await store.verify('r1')).firstBreak).toMatchObject({
        seq: 1,
        reason: 'missing-hash',
      });
    });

    it('verifies from the anchor a purge left', async () => {
      const chain = db.chains.get('r1')!;
      chain.anchorSeq = 2n;
      chain.anchorHash = db.rows[1]!.hash;
      db.rows.splice(0, 2);
      expect(await store.verify('r1')).toMatchObject({
        ok: true,
        checked: 3,
        anchor: { seq: 2 },
      });
    });

    it('while older rows wait for the backfill, new events are numbered but not hashed', async () => {
      const chain = db.chains.get('r1')!;
      // Positions reserved for rows written before the chain existed.
      chain.legacyNext = 1n;
      chain.legacyEnd = 3n;
      const out = await store.append(event(6));
      expect(out).toEqual({ id: expect.any(String), seq: 6, hash: null });
      expect(db.rows[5]).toMatchObject({ seq: 6n, prevHash: null, hash: null });
      expect(db.chains.get('r1')).toMatchObject({ lastSeq: 6n, sealedSeq: 5n });
      const v = await store.verify('r1');
      expect(v).toMatchObject({ ok: true, checked: 5, pending: 1 });
    });

    it('a realm without events verifies, with nothing checked', async () => {
      expect(await store.verify('other')).toMatchObject({
        ok: true,
        checked: 0,
        head: { seq: 0, hash: GENESIS_HASH },
      });
    });
  });
});
