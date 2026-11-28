import { ConflictException, NotFoundException } from '@nestjs/common';
import { RealmSigningKeysService } from './realm-signing-keys.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';

interface Row {
  realmId: string;
  kid: string;
  algorithm: string;
  publicKey: string;
  privateKey: string;
  active: boolean;
  createdAt: Date;
}

/** Just enough of Prisma over an in-memory realm_signing_keys table. */
function fakePrisma() {
  const rows: Row[] = [];
  let clock = 1_000;
  const match = (r: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      const val = (r as unknown as Record<string, unknown>)[k];
      if (v && typeof v === 'object' && 'not' in v)
        return val !== (v as { not: unknown }).not;
      return val === v;
    });
  const newestFirst = (a: Row, b: Row) =>
    b.createdAt.getTime() - a.createdAt.getTime();
  const pick = (r: Row, select?: Record<string, boolean>) =>
    select
      ? Object.fromEntries(
          Object.keys(select).map((k) => [
            k,
            (r as unknown as Record<string, unknown>)[k],
          ]),
        )
      : r;
  const realmSigningKey = {
    create: jest.fn(
      async ({ data }: { data: Omit<Row, 'active' | 'createdAt'> }) => {
        const row = {
          active: true,
          createdAt: new Date(clock++),
          ...data,
        } as Row;
        rows.push(row);
        return row;
      },
    ),
    findMany: jest.fn(
      async ({
        where,
        select,
      }: {
        where: Record<string, unknown>;
        select?: Record<string, boolean>;
      }) =>
        rows
          .filter((r) => match(r, where))
          .sort(newestFirst)
          .map((r) => pick(r, select)),
    ),
    findFirst: jest.fn(
      async ({
        where,
        select,
      }: {
        where: Record<string, unknown>;
        select?: Record<string, boolean>;
      }) => {
        const r = rows.filter((x) => match(x, where)).sort(newestFirst)[0];
        return r ? pick(r, select) : null;
      },
    ),
    deleteMany: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const gone = rows.filter((r) => match(r, where));
        for (const g of gone) rows.splice(rows.indexOf(g), 1);
        return { count: gone.length };
      },
    ),
  };
  const prisma = {
    realm: {
      findUnique: jest.fn(async ({ where }: { where: { name: string } }) =>
        where.name === 'acme' ? { id: 'r1' } : null,
      ),
    },
    realmSigningKey,
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ realmSigningKey }),
    ),
  };
  return { prisma, rows };
}

describe('RealmSigningKeysService', () => {
  const crypto = new CryptoService();
  const jwk = new JwkService();
  let db: ReturnType<typeof fakePrisma>;
  let service: RealmSigningKeysService;

  beforeEach(async () => {
    db = fakePrisma();
    service = new RealmSigningKeysService(db.prisma as any, crypto, jwk);
    // The realm's first key, as realm creation makes it.
    await db.prisma.realmSigningKey.create({
      data: {
        realmId: 'r1',
        ...signingKeySecrets.createData(crypto, await jwk.generateRsaKeyPair()),
      },
    });
  });

  it('lists the published keys, the current one first, without key material', async () => {
    const [only] = await service.list('acme');
    expect(only).toEqual({
      kid: db.rows[0]!.kid,
      algorithm: 'RS256',
      createdAt: expect.any(String),
      current: true,
    });
    expect(Object.keys(only!)).not.toContain('privateKey');
    expect(Object.keys(only!)).not.toContain('publicKey');
  });

  it('a rotation adds the current key and keeps the previous one published', async () => {
    const first = db.rows[0]!.kid;
    const r = await service.rotate('acme');
    expect(r.current).not.toBe(first);
    expect(r.retired).toEqual([]);
    expect(r.keys.map((k) => [k.kid, k.current])).toEqual([
      [r.current, true],
      [first, false],
    ]);
    // The new private key is stored encrypted, like every signing key.
    const stored = db.rows.find((x) => x.kid === r.current)!;
    expect(stored.privateKey).not.toContain('PRIVATE KEY');
    expect(signingKeySecrets.privateKeyPem(crypto, stored)).toContain(
      '-----BEGIN PRIVATE KEY-----',
    );
  });

  it('an emergency rotation retires every other key in the same step', async () => {
    const first = db.rows[0]!.kid;
    await service.rotate('acme');
    const r = await service.rotate('acme', { retirePrevious: true });
    expect(r.retired).toHaveLength(2);
    expect(r.retired).toContain(first);
    expect(r.keys).toEqual([
      expect.objectContaining({ kid: r.current, current: true }),
    ]);
    expect(db.rows.map((x) => x.kid)).toEqual([r.current]);
    expect(db.prisma.$transaction).toHaveBeenCalled();
  });

  it('retires a previous key; refuses the current one, and an unknown one', async () => {
    const first = db.rows[0]!.kid;
    await expect(service.retire('acme', first)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const r = await service.rotate('acme');
    await expect(service.retire('acme', r.current)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const done = await service.retire('acme', first);
    expect(done.retired).toBe(first);
    expect(done.keys.map((k) => k.kid)).toEqual([r.current]);
    await expect(service.retire('acme', first)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('a realm that does not exist is 404', async () => {
    await expect(service.list('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.rotate('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.retire('nope', 'k')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
