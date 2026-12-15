import { hash as digest, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import type { DelegatedActor } from './admin-event-delegation.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Tamper-evident admin events: a hash chain per realm.
 *
 * Every admin event gets a position (`seq`, 1, 2, 3, ... per realm) and
 *
 *     hash = SHA-256( prevHash + "\n" + canonicalRow(row) )   (hex)
 *
 * where `prevHash` is the hash of the row before it (GENESIS_HASH for the
 * first). Changing any recorded field of a row changes its hash; deleting,
 * inserting or reordering rows breaks the link of the row after them; and
 * deleting rows at the end leaves the chain's head (admin_event_chains)
 * pointing at a row that is gone. `verify` walks the chain and reports the
 * first break.
 *
 * - Appending locks the realm's admin_event_chains row (SELECT ... FOR
 *   UPDATE), so two events of one realm are never chained against the same
 *   predecessor; events of different realms do not wait on each other.
 * - Rows written before the chain existed are numbered and hashed by the
 *   backfill (AdminEventChainService), a batch per transaction, in the order
 *   they were written: the migration reserved positions 1..n of each realm
 *   for them. Until a realm's backfill is done, its new events get their
 *   position at once and their hash from the backfill ("pending").
 * - Retention deletes only a prefix of the chain, and records the hash of
 *   the last deleted row as the chain's anchor: what remains still verifies.
 *   Clearing a realm's events moves the anchor to the head.
 *
 * What it does not do: someone who can write the database can rewrite a row
 * and recompute every hash after it, the head included. Comparing the head
 * hash with a copy kept elsewhere catches that; every event sent to an audit
 * log stream carries its `seq` and `hash` for exactly this.
 *
 * Login events are not chained: they are written on the sign-in path, at
 * far higher rates, and best-effort (a failed write does not fail the
 * sign-in); serializing them per realm would put a lock on every sign-in.
 */

/** The `prevHash` of a realm's first event. */
export const GENESIS_HASH = '0'.repeat(64);

/** Names the canonical form; part of every hash, so it can change later. */
export const CHAIN_FORMAT = 'idenplane.admin-event.v1';

/** Rows read (and at most written) per transaction by the backfill and verify. */
export const CHAIN_BATCH = 1000;

const TX_OPTIONS = { maxWait: 60_000, timeout: 120_000 };

/** The recorded fields of an admin event, as hashed. */
export interface ChainedRow {
  seq: bigint;
  id: string;
  realmId: string;
  adminUserId: string;
  operationType: string;
  resourceType: string;
  resourcePath: string;
  representation: unknown;
  delegation?: unknown;
  ipAddress: string | null;
  createdAt: Date;
}

/**
 * A JSON value with its object keys sorted (by UTF-16 code unit, as
 * Array.prototype.sort does) and no whitespace, so the same value always
 * gives the same text, whatever key order the database returns. Undefined
 * object members are left out and undefined array items are null, as in
 * JSON.stringify.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** The value as it comes back from a JSON column (no Dates, no undefined). */
export function asStoredJson(value: unknown): unknown {
  return value === undefined || value === null
    ? null
    : (JSON.parse(JSON.stringify(value)) as unknown);
}

/** The canonical text of a row: what its hash covers. */
export function canonicalRow(row: ChainedRow): string {
  return canonicalJson([
    CHAIN_FORMAT,
    row.seq.toString(),
    row.id,
    row.realmId,
    row.adminUserId,
    row.operationType,
    row.resourceType,
    row.resourcePath,
    asStoredJson(row.representation),
    row.ipAddress ?? null,
    row.createdAt.toISOString(),
    // Old events must still verify byte for byte. Only a delegated event
    // adds a field, so changing or dropping its attribution breaks the link.
    ...(row.delegation == null ? [] : [asStoredJson(row.delegation)]),
  ]);
}

/**
 * The hash of a row chained after `prevHash`: an integrity digest of a
 * record (whose secrets are already redacted), not a stored credential, so
 * a fast hash is what it needs; verify recomputes it for every row.
 */
export function chainHash(prevHash: string, row: ChainedRow): string {
  return digest('sha256', `${prevHash}\n${canonicalRow(row)}`, 'hex');
}

/** An admin event to record. */
export interface NewAdminEvent {
  realmId: string;
  adminUserId: string;
  operationType: string;
  resourceType: string;
  resourcePath: string;
  representation?: unknown;
  delegation?: DelegatedActor['delegation'];
  ipAddress?: string | null;
}

/** Where a recorded event landed in its chain. */
export interface AppendedEvent {
  id: string;
  seq: number;
  /** Null while the realm's backfill is still running. */
  hash: string | null;
}

/** The first place a realm's chain does not verify. */
export interface ChainBreak {
  /** The row where it shows (null: rows are missing at the end). */
  seq: number | null;
  id: string | null;
  createdAt: string | null;
  reason: 'modified' | 'linkage' | 'missing-hash' | 'truncated';
  message: string;
}

/** The result of walking a realm's chain. */
export interface ChainVerification {
  ok: boolean;
  /** Rows whose hash was checked. */
  checked: number;
  /** Rows not hashed yet (backfill still running); not checked. */
  pending: number;
  /** Rows before this were deleted by retention or a clear. */
  anchor: { seq: number; hash: string };
  /** The last hashed row, as the chain records it. */
  head: { seq: number; hash: string };
  firstBreak: ChainBreak | null;
  verifiedAt: string;
}

type Tx = Prisma.TransactionClient;

/**
 * An admin event row as the API returns it: `seq` is a BIGINT, which JSON
 * cannot carry, so it becomes a number.
 */
export function adminEventJson<
  T extends { seq: bigint | null; delegation?: unknown },
>(row: T) {
  const { seq, delegation, ...event } = row;
  return {
    ...event,
    seq: typeof seq === 'bigint' ? Number(seq) : seq,
    ...(delegation == null ? {} : { delegation }),
  };
}

const ROW_SELECT = {
  id: true,
  realmId: true,
  adminUserId: true,
  operationType: true,
  resourceType: true,
  resourcePath: true,
  representation: true,
  delegation: true,
  ipAddress: true,
  createdAt: true,
  seq: true,
  prevHash: true,
  hash: true,
} as const;

/**
 * The chain's storage: append, backfill, verify, retention. A plain class
 * over Prisma, so EventsService and the clean-up job use the same code.
 */
export class AdminEventChainStore {
  constructor(private readonly prisma: PrismaService) {}

  /** Locks (creating if needed) and reads the realm's chain head. */
  private async lock(tx: Tx, realmId: string) {
    await tx.$executeRaw`INSERT INTO "admin_event_chains" ("realm_id") VALUES (${realmId}) ON CONFLICT ("realm_id") DO NOTHING`;
    await tx.$queryRaw`SELECT 1 FROM "admin_event_chains" WHERE "realm_id" = ${realmId} FOR UPDATE`;
    return tx.adminEventChain.findUniqueOrThrow({ where: { realmId } });
  }

  /** Records an admin event at the end of its realm's chain. */
  async append(event: NewAdminEvent): Promise<AppendedEvent> {
    return this.prisma.$transaction(async (tx) => {
      const chain = await this.lock(tx, event.realmId);
      const seq = chain.lastSeq + 1n;
      const row = {
        seq,
        id: randomUUID(),
        realmId: event.realmId,
        adminUserId: event.adminUserId,
        operationType: event.operationType,
        resourceType: event.resourceType,
        resourcePath: event.resourcePath,
        representation: asStoredJson(event.representation),
        delegation: event.delegation,
        ipAddress: event.ipAddress ?? null,
        createdAt: new Date(),
      } satisfies ChainedRow;
      // Hashed now unless older rows of the realm still wait for the backfill.
      const caughtUp =
        chain.sealedSeq === chain.lastSeq && chain.legacyNext > chain.legacyEnd;
      const prevHash = caughtUp ? (chain.headHash ?? GENESIS_HASH) : null;
      const hash = prevHash !== null ? chainHash(prevHash, row) : null;
      await tx.adminEvent.create({
        data: {
          ...row,
          representation:
            row.representation === null
              ? Prisma.DbNull
              : (row.representation as Prisma.InputJsonValue),
          prevHash,
          hash,
        },
      });
      await tx.adminEventChain.update({
        where: { realmId: event.realmId },
        data: caughtUp
          ? { lastSeq: seq, sealedSeq: seq, headHash: hash }
          : { lastSeq: seq },
      });
      return { id: row.id, seq: Number(seq), hash };
    }, TX_OPTIONS);
  }

  /**
   * The realms whose chain has rows waiting for a position or a hash: the
   * ones the migration reserved positions for, those with unhashed rows,
   * and, when `stragglers`, those with rows an older version wrote without
   * a position (a rolling upgrade).
   */
  async realmsToSeal(stragglers: boolean): Promise<string[]> {
    const waiting = await this.prisma.$queryRaw<{ realm_id: string }[]>`
      SELECT "realm_id" FROM "admin_event_chains"
       WHERE "sealed_seq" < "last_seq" OR "legacy_next" <= "legacy_end"`;
    const ids = new Set(waiting.map((r) => r.realm_id));
    if (stragglers) {
      for (const realm of await this.prisma.realm.findMany({
        select: { id: true },
      })) {
        if (ids.has(realm.id)) continue;
        const unplaced = await this.prisma.adminEvent.findFirst({
          where: { realmId: realm.id, seq: null },
          select: { id: true },
        });
        if (unplaced) ids.add(realm.id);
      }
    }
    return [...ids];
  }

  /** Brings a realm's chain up to date, a batch per transaction. */
  async seal(realmId: string, stop: () => boolean = () => false) {
    let placed = 0;
    let sealed = 0;
    while (!stop()) {
      const step = await this.prisma.$transaction(
        (tx) => this.sealBatch(tx, realmId),
        TX_OPTIONS,
      );
      placed += step.placed;
      sealed += step.sealed;
      if (!step.more) break;
    }
    return { placed, sealed };
  }

  private async sealBatch(
    tx: Tx,
    realmId: string,
  ): Promise<{ placed: number; sealed: number; more: boolean }> {
    const chain = await this.lock(tx, realmId);

    // 1. Rows without a position (written before the chain), oldest first:
    //    into the reserved positions, or after the end once those are used.
    const unplaced = await tx.adminEvent.findMany({
      where: { realmId, seq: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: CHAIN_BATCH,
    });
    if (unplaced.length > 0) {
      let next = chain.legacyNext;
      let last = chain.lastSeq;
      const values = unplaced.map((r) => {
        const seq = next <= chain.legacyEnd ? next++ : ++last;
        return Prisma.sql`(${r.id}::text, ${seq}::bigint)`;
      });
      await tx.$executeRaw`
        UPDATE "admin_events" AS t SET "seq" = v.seq
          FROM (VALUES ${Prisma.join(values)}) AS v(id, seq)
         WHERE t.id = v.id`;
      await tx.adminEventChain.update({
        where: { realmId },
        data: { legacyNext: next, lastSeq: last },
      });
      return { placed: unplaced.length, sealed: 0, more: true };
    }

    // 2. Every row has a position: hash the unhashed ones in order.
    const rows = await tx.adminEvent.findMany({
      where: { realmId, seq: { gt: chain.sealedSeq } },
      orderBy: { seq: 'asc' },
      select: ROW_SELECT,
      take: CHAIN_BATCH,
    });
    let prev = chain.headHash ?? GENESIS_HASH;
    const values: Prisma.Sql[] = [];
    for (const r of rows) {
      const hash = chainHash(prev, { ...r, seq: r.seq! });
      values.push(Prisma.sql`(${r.id}::text, ${prev}::text, ${hash}::text)`);
      prev = hash;
    }
    if (values.length > 0) {
      await tx.$executeRaw`
        UPDATE "admin_events" AS t SET "prev_hash" = v.prev, "hash" = v.hash
          FROM (VALUES ${Prisma.join(values)}) AS v(id, prev, hash)
         WHERE t.id = v.id`;
    }
    const more = rows.length === CHAIN_BATCH;
    await tx.adminEventChain.update({
      where: { realmId },
      data: {
        // Reserved positions whose rows were deleted before they were placed
        // stay unused; once every row is hashed the chain is caught up.
        legacyNext: chain.legacyEnd + 1n,
        sealedSeq: more ? rows[rows.length - 1].seq! : chain.lastSeq,
        headHash: values.length > 0 ? prev : chain.headHash,
      },
    });
    return { placed: 0, sealed: rows.length, more };
  }

  /**
   * Walks a realm's chain from its anchor to its head and reports the first
   * row that does not verify. One repeatable-read transaction, so events
   * recorded meanwhile do not show as breaks.
   */
  async verify(realmId: string): Promise<ChainVerification> {
    return this.prisma.$transaction(
      async (tx) => {
        const chain = await tx.adminEventChain.findUnique({
          where: { realmId },
        });
        const anchorSeq = chain?.anchorSeq ?? 0n;
        const anchorHash = chain?.anchorHash ?? GENESIS_HASH;
        const sealedSeq = chain?.sealedSeq ?? 0n;
        const headHash = chain?.headHash ?? GENESIS_HASH;
        const pending = await tx.adminEvent.count({
          where: {
            realmId,
            OR: [{ seq: null }, { seq: { gt: sealedSeq } }],
          },
        });
        const result = (
          checked: number,
          firstBreak: ChainBreak | null,
        ): ChainVerification => ({
          ok: firstBreak === null,
          checked,
          pending,
          anchor: { seq: Number(anchorSeq), hash: anchorHash },
          head: { seq: Number(sealedSeq), hash: headHash },
          firstBreak,
          verifiedAt: new Date().toISOString(),
        });
        const at = (
          r: { seq: bigint | null; id: string; createdAt: Date },
          reason: ChainBreak['reason'],
          message: string,
        ): ChainBreak => ({
          seq: r.seq === null ? null : Number(r.seq),
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          reason,
          message,
        });

        let expectedPrev = anchorHash;
        let cursor = anchorSeq;
        let checked = 0;
        for (;;) {
          const rows = await tx.adminEvent.findMany({
            where: { realmId, seq: { gt: cursor, lte: sealedSeq } },
            orderBy: { seq: 'asc' },
            select: ROW_SELECT,
            take: CHAIN_BATCH,
          });
          for (const r of rows) {
            if (r.hash === null || r.prevHash === null) {
              return result(
                checked,
                at(
                  r,
                  'missing-hash',
                  'The row has no hash, though its position is in the hashed part of the chain.',
                ),
              );
            }
            if (r.prevHash !== expectedPrev) {
              return result(
                checked,
                at(
                  r,
                  'linkage',
                  'The row does not follow the one before it: a row before it was deleted, inserted or reordered.',
                ),
              );
            }
            if (chainHash(r.prevHash, { ...r, seq: r.seq! }) !== r.hash) {
              return result(
                checked,
                at(
                  r,
                  'modified',
                  'The row was changed after it was recorded: its hash does not match its content.',
                ),
              );
            }
            expectedPrev = r.hash;
            cursor = r.seq!;
            checked++;
          }
          if (rows.length < CHAIN_BATCH) break;
        }
        if (expectedPrev !== headHash) {
          return result(checked, {
            seq: null,
            id: null,
            createdAt: null,
            reason: 'truncated',
            message:
              'The last rows of the chain are missing: the last remaining row is not the head the chain recorded.',
          });
        }
        return result(checked, null);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 60_000,
        timeout: 600_000,
      },
    );
  }

  /**
   * Retention: deletes the realm's admin events older than `cutoff`. Only a
   * prefix of the chain goes (up to the first row that is newer or not
   * hashed yet), and the hash of its last row becomes the anchor, so the
   * rest still verifies. Rows the backfill has not placed yet are not in
   * the chain and simply go.
   */
  async purgeBefore(realmId: string, cutoff: Date): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const chain = await this.lock(tx, realmId);
      let count = (
        await tx.adminEvent.deleteMany({
          where: { realmId, seq: null, createdAt: { lt: cutoff } },
        })
      ).count;
      const keep = await tx.adminEvent.findFirst({
        where: {
          realmId,
          seq: { gt: chain.anchorSeq },
          OR: [{ createdAt: { gte: cutoff } }, { hash: null }],
        },
        orderBy: { seq: 'asc' },
        select: { seq: true },
      });
      const last = await tx.adminEvent.findFirst({
        where: {
          realmId,
          seq: {
            gt: chain.anchorSeq,
            lte: chain.sealedSeq,
            ...(keep?.seq != null ? { lt: keep.seq } : {}),
          },
          createdAt: { lt: cutoff },
        },
        orderBy: { seq: 'desc' },
        select: { seq: true, hash: true },
      });
      if (last?.seq != null && last.hash !== null) {
        count += (
          await tx.adminEvent.deleteMany({
            where: { realmId, seq: { lte: last.seq } },
          })
        ).count;
        await tx.adminEventChain.update({
          where: { realmId },
          data: { anchorSeq: last.seq, anchorHash: last.hash },
        });
      }
      return count;
    }, TX_OPTIONS);
  }

  /** Deletes all of a realm's admin events; the chain goes on from its head. */
  async clear(realmId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const chain = await this.lock(tx, realmId);
      await tx.adminEvent.deleteMany({ where: { realmId } });
      await tx.adminEventChain.update({
        where: { realmId },
        data: {
          anchorSeq: chain.lastSeq,
          anchorHash: chain.headHash,
          sealedSeq: chain.lastSeq,
          legacyNext: chain.legacyEnd + 1n,
        },
      });
    }, TX_OPTIONS);
  }
}
